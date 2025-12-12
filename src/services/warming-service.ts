import { FastifyInstance } from "fastify";
import { sessions, links, SessionMetadata } from "../db/schema";
import { eq, ne, and } from "drizzle-orm";
import * as fs from 'fs';
import * as path from 'path';

interface LinkConfig {
    interactionStrength: number;
    lastInteractionTime?: string;
    nextInteractionScheduled: string;
    nextMessageIndex?: number;
    messagesRemainingInTurn?: number;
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
                        interactionStrength: interactionStrength ?? Math.random(), // Use provided or Random 0-1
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
        // Check if queue is paused
        const isPaused = await this.fastify.redis.get("queue:paused");
        if (isPaused === "true") {
            console.log(`[Warming] Queue is paused. Skipping schedule for link ${linkId}`);
            return;
        }

        // Use Redis queue to schedule
        // delayMs should be calculated based on interval
        await this.fastify.queue.add(
            "warmingMessage",
            { linkId },
            { delay: delayMs },
        );
    }

    async processWarmingMessage(linkId: number) {
        console.log(`[Warming] Processing link ${linkId}...`);
        const link = await this.fastify.db.query.links.findFirst({
            where: eq(links.id, linkId),
            with: {
                targetSession: true,
                sourceSession: true,
                targetGroup: true,
            },
        });

        if (!link) return;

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

            // Check if BOTH sessions are active AND connected
            if (
                !link.sourceSession?.isActive ||
                !link.sourceSession?.isConnected ||
                !link.targetSession?.isActive ||
                !link.targetSession?.isConnected
            ) {
                console.log(
                    `[Warming] Stopping DM Link ${linkId}: One or both sessions disconnected or inactive.`,
                );
                return;
            }
        }

        if (!destinationJid) {
            console.log(`[Warming] Link ${linkId} has no valid destination.`);
            return;
        }

        const gConfig = await this.fastify.db.query.globalConfig.findFirst();
        const minInterval = gConfig?.minMessageInterval || 1000;
        const maxInterval = gConfig?.maxMessageInterval || 5000;
        const maxConsecutive = gConfig?.maxConsecutiveMessageCount || 5;
        const minTyping = 2000;
        const maxTyping = 5000;

        let config = link.config as LinkConfig;
        let messagesRemaining = config.messagesRemainingInTurn || 0;

        // Start a new turn if needed
        if (messagesRemaining <= 0) {
            const burstSize = this.calculateDelay(1, maxConsecutive);
            messagesRemaining = burstSize;
            console.log(`[Warming] Link ${linkId} starting new turn with ${burstSize} messages.`);
        }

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

        } catch (e) {
            console.error(`[Warming] Failed to send message for link ${linkId}:`, e);
        }

        // Update state
        let nextIndex = (config.nextMessageIndex || 0);
        if (contentType === 'text') {
            nextIndex++; // Only increment index for text messages to keep order
        }
        messagesRemaining--;

        // Determine Base Delay
        let minDelay = 0;
        let maxDelay = 0;

        if (messagesRemaining > 0) {
            // Burst mode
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
                    interactionStrength: interactionStrength // Ensure preserved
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
        for (const window of distribution) {
            const start = parseTime(window.startTime);
            const end = parseTime(window.endTime);
            if (currentMinutes >= start && currentMinutes < end) {
                return { inWindow: true, intensity: window.intensity || 1.0, nextStart: date };
            }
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


}
