import { FastifyInstance } from "fastify";
import { sessions, links, SessionMetadata, messageLogs } from "../db/schema";
import { eq, ne, and } from "drizzle-orm";
import * as fs from 'fs';
import * as path from 'path';

interface LinkConfig {
    interactionStrength: number;
    relationshipDeviation?: number;
    lastInteractionTime?: string;
    nextInteractionScheduled: string;
    nextMessageIndex?: number;
    messagesRemainingInTurn?: number;
    hasReceivedMessage?: boolean;
    lastMessageFrom?: 'me' | 'other';
}

export class WarmingService {
    fastify: FastifyInstance;

    constructor(fastify: FastifyInstance) {
        this.fastify = fastify;
    }

    async onSessionConnected(sessionId: string) {
        console.log(`[Warming] onSessionConnected triggered for ${sessionId}`);
        const currentSessionId = parseInt(sessionId);

        // Fetch current session to check ownership
        const currentSession = await this.fastify.db.query.sessions.findFirst({
            where: eq(sessions.id, currentSessionId)
        });

        // Only create warming links for system-owned sessions
        if (!currentSession || !currentSession.isOwned) {
            console.log(`[Warming] Session ${sessionId} is a user session (or not found). Skipping warming links.`);
            return;
        }

        const metadata = currentSession.metadata as SessionMetadata;
        const prob = metadata?.sendSelfProbability || 0; // Default to 0

        // 0. Handle Self-Message Link
        if (prob > 0) {
            console.log(`[Warming] Session ${sessionId} has sendSelfProbability ${prob}. Ensuring self-link.`);
            // Create loopback link with defined probability as interaction strength
            await this.ensureLink(currentSessionId, currentSessionId, prob);
        }

        // Find all other ACTIVE sessions (potential peers) that are ALSO owned system sessions
        // We do NOT filter by 'isConnected' here yet, because we want to ensure
        // the Link record exists even if the peer is offline right now.
        const peerSessions = await this.fastify.db.query.sessions.findMany({
            where: and(
                ne(sessions.id, parseInt(sessionId)),
                eq(sessions.isActive, true),
                eq(sessions.isOwned, true)
            )
        });

        console.log(`[Warming] Found ${peerSessions.length} active peers for ${sessionId}`);

        for (const peer of peerSessions) {
            // 1. Handle Outgoing Link (Current -> Peer)
            await this.ensureLink(currentSessionId, peer.id);

            // 2. Handle Incoming Link (Peer -> Current)
            // We must wake up the peer to start messaging us again
            await this.ensureLink(peer.id, currentSessionId);
        }
    }

    // Helper for random delay
    calculateDelay(min: number, max: number) {
        return Math.floor(Math.random() * (max - min + 1)) + min;
    }

    async ensureLink(sourceId: number, targetId: number, interactionStrength?: number) {
        const existingLink = await this.fastify.db.query.links.findFirst({
            where: and(
                eq(links.sourceSessionId, sourceId),
                eq(links.targetSessionId, targetId),
            ),
        });

        // Get global config for delay calculation
        const gConfig = await this.fastify.db.query.globalConfig.findFirst();
        const minInterval = gConfig?.minMessageInterval || 1000;
        const maxInterval = gConfig?.maxMessageInterval || 5000;

        if (!existingLink) {
            // Initial random delay to stagger start
            const startDelay = this.calculateDelay(minInterval, maxInterval);
            const nextScheduled = new Date(Date.now() + startDelay).toISOString();

            // Create new link
            const [newLink] = await this.fastify.db
                .insert(links)
                .values({
                    sourceSessionId: sourceId,
                    targetSessionId: targetId,
                    linkType: "dm",
                    config: {
                        // Interaction Strength: Normal Distribution centered at 0.65, sigma 0.15
                        interactionStrength: interactionStrength ?? this.clamp(this.randomGaussian(0.65, 0.15), 0, 1),

                        // Relationship Deviation (Volatility): Normal Distribution centered at 0.20, sigma 0.05
                        relationshipDeviation: this.clamp(this.randomGaussian(0.20, 0.05), 0, 1),

                        nextInteractionScheduled: nextScheduled,
                        nextMessageIndex: 0,
                        messagesRemainingInTurn: 0, // Start ready for a new turn
                    },
                })
                .returning();
            console.log(`Created warming link: ${sourceId} -> ${targetId} (Strength: ${interactionStrength ?? 'Random'})`);

            // Schedule first message
            await this.scheduleWarmingMessage(newLink.id, startDelay);
        } else {
            // If interactionStrength is provided and different, update it
            const currentConfig = existingLink.config as LinkConfig;
            let newConfig = { ...currentConfig };

            if (interactionStrength !== undefined && currentConfig.interactionStrength !== interactionStrength) {
                newConfig.interactionStrength = interactionStrength;
            }

            // Resume warming if link exists (e.g. reconnected)
            // But if it's already scheduled in future, maybe we don't need to force update?
            // "Resume" logic usually implies it might have been dormant. 
            // For now, we preserve the "resume" behavior but only update DB if config changed.

            console.log(`Resuming warming link: ${sourceId} -> ${targetId}`);
            // Resume with a random delay to prevent instant burst upon reconnect
            const resumeDelay = this.calculateDelay(minInterval, maxInterval);
            const nextScheduled = new Date(Date.now() + resumeDelay).toISOString();

            // We always update nextScheduled on "ensureLink" call as per original logic (resetting dormancy)
            // But be careful not to overwrite if it's already active? 
            // Original logic: Always set nextScheduled. 

            newConfig.nextInteractionScheduled = nextScheduled;
            newConfig.messagesRemainingInTurn = 0;

            await this.fastify.db.update(links)
                .set({
                    config: newConfig
                })
                .where(eq(links.id, existingLink.id));

            await this.scheduleWarmingMessage(existingLink.id, resumeDelay);
        }
    }

    async scheduleWarmingMessage(linkId: number, delayMs: number) {


        // Use Redis queue to schedule
        // delayMs should be calculated based on interval
        await this.fastify.queue.add(
            "warmingMessage",
            { linkId },
            { delay: delayMs },
        );
    }

    /**
     * Standard Box-Muller transform to generate Gaussian distributed numbers.
     * @param mean Center of the distribution
     * @param stdDev Standard Deviation (measure of spread)
     * @returns A number fitting the distribution
     */
    private randomGaussian(mean: number, stdDev: number): number {
        const u1 = Math.random();
        const u2 = Math.random();

        const z0 = Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
        // z0 is standard normal (mean 0, std 1)

        return z0 * stdDev + mean;
    }

    private clamp(value: number, min: number, max: number): number {
        return Math.min(Math.max(value, min), max);
    }

    async processWarmingMessage(linkId: number) {
        console.log(`[Warming] Processing message logic for linkId: ${linkId}`);

        // 1. Check if link still exists and activeng] Processing link ${linkId}...`);
        const link = await this.fastify.db.query.links.findFirst({
            where: eq(links.id, linkId),
            with: {
                targetSession: true,
                sourceSession: true,
                targetGroup: true,
            },
        });

        if (!link) return;

        // ─── Staleness Check ───
        // Detect if this job was superseded by a reconnect.
        // If DB's nextInteractionScheduled is significantly in the future,
        // it means ensureLink() created a NEWER schedule, and THIS job is outdated.
        const currentConfig = link.config as LinkConfig;
        const dbScheduledTime = new Date(currentConfig.nextInteractionScheduled).getTime();
        const now = Date.now();
        const TOLERANCE_MS = 5000; // 5 second tolerance

        if (dbScheduledTime > now + TOLERANCE_MS) {
            console.log(
                `[Warming] Skipping outdated job for link ${linkId}. ` +
                `DB expects next at ${currentConfig.nextInteractionScheduled}, but job ran at ${new Date().toISOString()}`
            );
            return;
        }
        // ────────────────────────

        let destinationJid: string | undefined;

        if (link.linkType === 'group' && link.targetGroup) {
            destinationJid = link.targetGroup.groupChatId as string;
            // For groups, we only check if source is active/connected
            if (!link.sourceSession?.isActive || !link.sourceSession?.isConnected) {
                console.log(`[Warming] Stopping Group Link ${linkId}: Source session disconnected/inactive.`);
                return;
            }
        } else if (link.linkType === 'dm' && link.targetSession) {
            destinationJid = link.targetSession.phoneNumber ? `${link.targetSession.phoneNumber}@s.whatsapp.net` : undefined;

            // Check if source is active/connected AND target is active (don't care if target is connected)
            if (
                !link.sourceSession?.isActive ||
                !link.sourceSession?.isConnected ||
                !link.targetSession?.isActive
            ) {
                console.log(
                    `[Warming] Stopping DM Link ${linkId}: Source disconnected/inactive OR Target inactive.`,
                );
                return;
            }
        }

        if (!destinationJid) {
            console.log(`[Warming] Link ${linkId} has no valid destination.`);
            return;
        }

        // ─── ENFORCEMENT OF "NON-OWNED FIRST" RULE ───
        // Rule: Chat cannot be initiated by isOwned account when the link is between isOwned <-> nonIsOwned.
        // It would always be sent by nonIsOwned account first.
        const sourceIsOwned = link.sourceSession.isOwned;
        const targetIsOwned = link.targetSession?.isOwned ?? false; // Default false if not found/applicable

        if (sourceIsOwned && !targetIsOwned) {
            // This is an Owned -> NonOwned link.
            // Check if we have received a message from them.
            if (!currentConfig.hasReceivedMessage) {
                console.log(`[Warming] SKIPPING initiation for Link ${linkId} (Owned -> NonOwned). Waiting for their first message.`);

                // We should probably reschedule this check for later to see if they msg usage?
                // Or just leave it dormant until the EVENT (onMessage) wakes us up?
                // If we return here, the queue job finishes. 
                // The link remains with its old schedule. 
                // Be careful about "Staleness" check next run? 

                // Better to update "nextInteractionScheduled" to the future so we don't busy-loop?
                // But BaileysService will update the link when a message COMES IN.
                // So if we just exit, we are fine. But let's bump the schedule to avoid immediate re-queueing by some polling mechanism if exists.
                // WarmingService doesn't poll, it relies on Queue.
                // BUT, if we don't schedule next, the chain stops. 
                // That's exactly what we want! We want it to STOP until triggered by incoming.
                return;
            }
        }
        // ─────────────────────────────────────────────

        const gConfig = await this.fastify.db.query.globalConfig.findFirst();
        const minInterval = gConfig?.minMessageInterval || 1000;
        const maxInterval = gConfig?.maxMessageInterval || 5000;
        const maxConsecutive = gConfig?.maxConsecutiveMessageCount || 5;
        const minTyping = 2000;
        const maxTyping = 5000;

        let config = link.config as LinkConfig;
        let messagesRemaining = config.messagesRemainingInTurn || 0;
        let nextIndex = (config.nextMessageIndex || 0);
        let didSend = false;
        let stillBursting = false; // Track if we'll still be in burst mode after sending


        // Start a new turn if needed
        if (messagesRemaining <= 0) {
            // CHECK: If last message was from ME, we should wait for reply (skip turn)
            if (config.lastMessageFrom === 'me') {
                console.log(`[Warming] Link ${linkId} waiting for reply (Last was ME). Skipping turn.`);

                // Still need to reschedule to check again later (in case we missed a hook or just to keep alive)
                // But we should roughly wait a "response time" before checking again? 
                // Or just standard interval? Standard interval is fine.
                // We'll behave as if we just finished a turn -> wait min/max interval

                // Reuse logic below for scheduling next check
                // We just set messagesRemaining = 0 so we don't send now.
                messagesRemaining = 0;
            } else {
                const burstSize = this.calculateDelay(1, maxConsecutive);
                messagesRemaining = burstSize;
                console.log(`[Warming] Link ${linkId} starting new turn with ${burstSize} messages.`);
            }
        }

        // DOUBLE CHECK: If messagesRemaining is still 0 (because we skipped), return early?
        // Actually, we need to run the scheduling logic at the bottom to ensure we wake up again.
        // So we wrap the Sending Logic in a check.

        if (messagesRemaining > 0) {


            // --- CONTENT SELECTION LOGIC ---
            const meta = link.sourceSession.metadata as SessionMetadata;
            const lang = meta?.language === 'cn' ? 'cn' : 'en';

            const imgRatio = meta?.imageSendRatio || 0;
            const vidRatio = meta?.videoSendRatio || 0;
            const voiceRatio = meta?.voiceSendRatio || 0;
            const roll = Math.random();

            let contentType: 'text' | 'image' | 'video' | 'voice' = 'text';
            if (roll < imgRatio) contentType = 'image';
            else if (roll < imgRatio + vidRatio) contentType = 'video';
            else if (roll < imgRatio + vidRatio + voiceRatio) contentType = 'voice';

            let payload: any = null;
            let typingDuration = 0;
            let logContent = '';

            try {
                if (contentType === 'text') {
                    // Load Text Messages
                    const filename = lang === 'cn' ? 'messages_cn.json' : 'messages.json';
                    const filePath = path.join(process.cwd(), 'src', 'data', 'messages', filename);

                    // Note: In production, cache this!
                    let msgList = [];
                    try {
                        const fileContent = fs.readFileSync(filePath, 'utf-8');
                        msgList = JSON.parse(fileContent);
                    } catch (err) {
                        console.error(`[Warming] Failed to load messages form ${filePath}: ${(err as Error).message}`);
                        msgList = [{ message: "Hello!" }];
                    }

                    const messageIndex = (config.nextMessageIndex || 0) % msgList.length;
                    const messageText = msgList[messageIndex].message;
                    payload = messageText; // String for text
                    logContent = `"${messageText.substring(0, 20)}..."`;

                    const wpm = meta?.typeSpeedWPM || 50;
                    const wordCount = messageText.split(/\s+/).length;
                    typingDuration = Math.floor((wordCount / wpm) * 60 * 1000);

                } else {
                    // Media
                    const dirMap = {
                        'image': 'images',
                        'video': 'videos',
                        'voice': 'voices'
                    };
                    const dirName = dirMap[contentType];
                    const dirPath = path.join(process.cwd(), 'src', 'data', dirName);

                    let fileBuffer: Buffer | null = null;
                    try {
                        const files = fs.readdirSync(dirPath).filter(f => !f.startsWith('.')); // Simple filter
                        if (files.length > 0) {
                            const randomFile = files[Math.floor(Math.random() * files.length)];
                            fileBuffer = fs.readFileSync(path.join(dirPath, randomFile));
                            logContent = `[${contentType.toUpperCase()}: ${randomFile}]`;
                        }
                    } catch (err) {
                        console.warn(`[Warming] Failed to load media from ${dirPath}: ${(err as Error).message}`);
                    }

                    if (fileBuffer) {
                        if (contentType === 'image') payload = { image: fileBuffer };
                        else if (contentType === 'video') payload = { video: fileBuffer };
                        else if (contentType === 'voice') payload = { audio: fileBuffer, ptt: true };

                        typingDuration = 3000 + Math.random() * 5000; // Fixed duration for "recording/uploading"
                    } else {
                        // Fallback to text if media fails
                        console.log(`[Warming] Fallback to text because no ${contentType} found.`);
                        contentType = 'text';
                        payload = "Hello!";
                        logContent = "Fallback Text";
                        typingDuration = 2000;
                    }
                }

                console.log(`[Warming] Session ${link.sourceSessionId} sending ${contentType} to ${link.targetSessionId} (typing ${typingDuration}ms)`);

                // 1. Send Typing/Recording Presence
                const presence = contentType === 'voice' ? 'recording' : 'composing';
                await this.fastify.baileys.sendPresenceUpdate(
                    link.sourceSessionId.toString(),
                    destinationJid,
                    presence
                );

                // 2. Wait
                await new Promise(resolve => setTimeout(resolve, typingDuration));

                // 3. Send Message
                await this.fastify.baileys.sendMessage(
                    link.sourceSessionId.toString(),
                    destinationJid,
                    payload,
                );

                // 4. Send Paused Presence
                await this.fastify.baileys.sendPresenceUpdate(
                    link.sourceSessionId.toString(),
                    destinationJid,
                    'paused'
                );

                console.log(
                    `[Warming] Session ${link.sourceSessionId} sent to ${destinationJid} (${messagesRemaining} left): ${logContent}`,
                );

                // 5. Auto-Archive (for OUTGOING)
                if (meta?.archiveAllChat) {
                    // Archive the chat for the SOURCE session
                    setTimeout(async () => {
                        await this.fastify.baileys.archiveChat(link.sourceSessionId.toString(), destinationJid!);
                    }, 3000); // Wait a bit after sending
                }

                // 6. Log the message
                await this.fastify.db.insert(messageLogs).values({
                    linkId: linkId,
                    messageType: contentType,
                });

            } catch (e) {
                console.error(`[Warming] Failed to send message for link ${linkId}:`, e);
            }

            // Capture burst state BEFORE decrementing (for delay calculation)
            // If messagesRemaining > 1, we'll still be bursting after this message
            stillBursting = messagesRemaining > 1;

            // Update state
            if (contentType === 'text') {
                nextIndex++; // Only increment index for text messages to keep order
            }
            messagesRemaining--;
            didSend = true;

        } // End of if (messagesRemaining > 0)

        // Determine Base Delay
        let minDelay = 0;
        let maxDelay = 0;

        // Use stillBursting flag (captured before decrement) to determine if we should use burst delays
        // This fixes the issue where consecutive messages were using long delays instead of short burst delays
        if (messagesRemaining > 0 || stillBursting) {
            // Burst mode - use short typing-like delays
            minDelay = minTyping;
            maxDelay = maxTyping;
        } else {
            // Inter-burst mode
            minDelay = minInterval;
            maxDelay = maxInterval;
        }

        let baseDelay = this.calculateDelay(minDelay, maxDelay);

        // --- APPLY MULTIPLIERS ---
        // 1. Interaction Strength (Config)
        const interactionStrength = config.interactionStrength || 1.0;

        // 2. Activity Distribution (Metadata)
        let activityMultiplier = 1.0;

        // Fetch session again to be sure of latest metadata
        const session = await this.fastify.db.query.sessions.findFirst({
            where: eq(sessions.id, link.sourceSessionId)
        });
        const sessionMeta = session?.metadata as SessionMetadata;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const distribution = sessionMeta?.activityDistribution as any[];

        let nextScheduledTime: Date;

        // Check if we are currently in a window to determine intensity
        // We use 'Now + BaseDelay' as the target time to check intensity
        const tentativeTime = new Date(Date.now() + baseDelay);

        let logMsgDetails = "";

        if (distribution && Array.isArray(distribution) && distribution.length > 0) {
            const { inWindow, intensity, nextStart } = this.checkActivityWindow(tentativeTime, distribution);

            if (inWindow) {
                // We are in a valid window, use its intensity
                activityMultiplier = intensity;
                // Calculate Adjusted Delay
                // Delay = Base / (Strength * Intensity)
                // Guard against 0
                const combinedMultiplier = interactionStrength * (activityMultiplier || 0.1);
                const finalMultiplier = combinedMultiplier <= 0 ? 0.1 : combinedMultiplier;

                const adjustedDelay = Math.floor(baseDelay / finalMultiplier);
                nextScheduledTime = new Date(Date.now() + adjustedDelay);

                logMsgDetails = `In Window (Intensity ${intensity}). Calc: ${baseDelay} / (${interactionStrength} * ${intensity}) = ${adjustedDelay}ms`;
            } else {
                // Not in window, schedule for next start
                // No delay calculation needed, purely time scheduling
                nextScheduledTime = nextStart;
                logMsgDetails = `Outside Window. Sleeping until Start: ${nextStart.toISOString()}`;
            }
        } else {
            // No distribution defined, use default multipliers
            const finalMultiplier = interactionStrength <= 0 ? 1 : interactionStrength;
            const adjustedDelay = Math.floor(baseDelay / finalMultiplier);
            nextScheduledTime = new Date(Date.now() + adjustedDelay);
            logMsgDetails = `No Activity Dist. Calc: ${baseDelay} / ${interactionStrength} = ${adjustedDelay}ms`;
        }

        const nextScheduled = nextScheduledTime.toISOString();
        const diffSeconds = Math.round((nextScheduledTime.getTime() - Date.now()) / 1000);

        console.log(`[Warming] Scheduled Link ${linkId}: ${logMsgDetails}. Next: ${nextScheduled} (in ${diffSeconds}s)`);

        await this.fastify.db
            .update(links)
            .set({
                config: {
                    ...config,
                    nextMessageIndex: nextIndex,
                    lastInteractionTime: new Date().toISOString(),
                    nextInteractionScheduled: nextScheduled,
                    messagesRemainingInTurn: messagesRemaining,
                    interactionStrength: interactionStrength, // Ensure preserved
                    lastMessageFrom: didSend ? 'me' : config.lastMessageFrom // If we sent, it's 'me'. If we skipped, keep old value (likely 'me').
                },
            })
            .where(eq(links.id, linkId));

        const delayUntilParams = nextScheduledTime.getTime() - Date.now();
        // Ensure non-negative
        const finalDelay = Math.max(0, delayUntilParams);

        await this.scheduleWarmingMessage(linkId, finalDelay);
    }

    private checkActivityWindow(date: Date, distribution: NonNullable<SessionMetadata['activityDistribution']>): { inWindow: boolean, intensity: number, nextStart: Date } {
        const parseTime = (t: string) => {
            const [h, m] = t.split(':').map(Number);
            return h * 60 + m;
        };

        const currentMinutes = date.getHours() * 60 + date.getMinutes();

        // 1. Check if in window
        let minIntensity: number | null = null;

        for (const window of distribution) {
            const start = parseTime(window.startTime);
            const end = parseTime(window.endTime);
            if (currentMinutes >= start && currentMinutes < end) {
                const val = window.intensity ?? 1.0;
                if (minIntensity === null || val < minIntensity) {
                    minIntensity = val;
                }
            }
        }

        if (minIntensity !== null) {
            return { inWindow: true, intensity: minIntensity, nextStart: date };
        }

        // 2. Not in window -> Find Next Start
        const sorted = [...distribution].sort((a, b) => parseTime(a.startTime) - parseTime(b.startTime));
        let nextStartStr: string | null = null;
        let daysToAdd = 0;

        for (const window of sorted) {
            if (parseTime(window.startTime) > currentMinutes) {
                nextStartStr = window.startTime;
                break;
            }
        }

        if (!nextStartStr) {
            nextStartStr = sorted[0].startTime;
            daysToAdd = 1;
        }

        const [h, m] = nextStartStr!.split(':').map(Number);
        const nextDate = new Date(date);
        nextDate.setDate(nextDate.getDate() + daysToAdd);
        nextDate.setHours(h, m, 0, 0);

        return { inWindow: false, intensity: 1.0, nextStart: nextDate };
    }

    async applyRelationshipDeviation() {
        console.log(`[Warming] Applying relationship deviation to all links...`);

        const allLinks = await this.fastify.db.query.links.findMany({
            with: {
                sourceSession: true
            }
        });

        let updatedCount = 0;

        for (const link of allLinks) {
            const config = link.config as LinkConfig;

            const deviation = config.relationshipDeviation || 0;
            if (deviation === 0) continue;

            // Variation using Gaussian distribution
            // Mean = 0 (no long term drift direction bias)
            // StdDev = deviation / 2 (95% of moves are within +/- deviation)
            const change = this.randomGaussian(0, deviation / 2);

            let newStrength = (config.interactionStrength || 0) + change;

            // Clamp between 0 and 1
            newStrength = this.clamp(newStrength, 0, 1);

            if (newStrength !== config.interactionStrength) {
                await this.fastify.db.update(links)
                    .set({
                        config: {
                            ...config,
                            interactionStrength: newStrength
                        }
                    })
                    .where(eq(links.id, link.id));
                updatedCount++;
            }
        }

        console.log(`[Warming] Applied relationship deviation to ${updatedCount} links.`);
    }
}
