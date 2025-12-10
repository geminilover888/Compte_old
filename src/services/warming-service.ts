import { FastifyInstance } from "fastify";
import { sessions, links } from "../db/schema";
import { eq, ne, and } from "drizzle-orm";
import messages from "../data/messages.json";

interface LinkConfig {
    interactionStrength: number;
    lastInteractionTime?: string;
    nextInteractionScheduled?: string;
    nextMessageIndex?: number;
    messagesRemainingInTurn?: number;
}

export class WarmingService {
    fastify: FastifyInstance;

    constructor(fastify: FastifyInstance) {
        this.fastify = fastify;
    }

    async onSessionConnected(sessionId: string) {
        const currentSessionId = parseInt(sessionId);

        // Find all other owned and active sessions
        const peerSessions = await this.fastify.db.query.sessions.findMany({
            where: and(
                eq(sessions.isOwned, true),
                eq(sessions.isActive, true),
                ne(sessions.id, currentSessionId),
            ),
        });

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

    async ensureLink(sourceId: number, targetId: number) {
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
                        interactionStrength: Math.random(), // Random 0-1
                        nextInteractionScheduled: nextScheduled,
                        nextMessageIndex: 0,
                        messagesRemainingInTurn: 0, // Start ready for a new turn
                    },
                })
                .returning();
            console.log(`Created warming link: ${sourceId} -> ${targetId}`);

            // Schedule first message
            await this.scheduleWarmingMessage(newLink.id, startDelay);
        } else {
            // Resume warming if link exists (e.g. reconnected)
            console.log(`Resuming warming link: ${sourceId} -> ${targetId}`);
            // Resume with a random delay to prevent instant burst upon reconnect
            const resumeDelay = this.calculateDelay(minInterval, maxInterval);
            const nextScheduled = new Date(Date.now() + resumeDelay).toISOString();

            await this.fastify.db.update(links)
                .set({
                    config: {
                        ...(existingLink.config as any),
                        nextInteractionScheduled: nextScheduled,
                        messagesRemainingInTurn: 0
                    }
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

    async processWarmingMessage(linkId: number) {
        console.log(`[Warming] Processing link ${linkId}...`);
        const link = await this.fastify.db.query.links.findFirst({
            where: eq(links.id, linkId),
            with: {
                targetSession: true,
                sourceSession: true, // Need source session to check connection
            },
        });

        if (!link) return;
        if (!link.targetSession?.phoneNumber) return;

        // Check if BOTH sessions are active AND connected
        if (
            !link.sourceSession?.isActive ||
            !link.sourceSession?.isConnected ||
            !link.targetSession?.isActive ||
            !link.targetSession?.isConnected
        ) {
            console.log(
                `[Warming] Stopping link ${linkId}: One or both sessions disconnected or inactive.`,
            );
            return; // Stop the loop
        }

        const gConfig = await this.fastify.db.query.globalConfig.findFirst();
        const minInterval = gConfig?.minMessageInterval || 1000; // Long delay min
        const maxInterval = gConfig?.maxMessageInterval || 5000; // Long delay max
        const maxConsecutive = gConfig?.maxConsecutiveMessageCount || 5;

        // Short delay for burst (typing simulation) - hardcoded or separate config?
        // Let's assume typing takes 2-5 seconds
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

        const messageIndex = (config.nextMessageIndex || 0) % messages.length;

        const messageText = messages[messageIndex].message;

        // Calculate typing duration
        const wpm = link.sourceSession.metadata?.typeSpeedWPM || 50; // Default 50 WPM
        const wordCount = messageText.split(/\s+/).length;
        // Formula: (words / wpm) * 60 * 1000 = duration in ms
        const typingDuration = Math.floor((wordCount / wpm) * 60 * 1000);

        console.log(`[Warming] Session ${link.sourceSessionId} typing to ${link.targetSessionId} for ${typingDuration}ms (${wordCount} words @ ${wpm} WPM)`);

        try {
            // 1. Send Typing Presence
            await this.fastify.baileys.sendPresenceUpdate(
                link.sourceSessionId.toString(),
                link.targetSession.phoneNumber,
                'composing'
            );

            // 2. Wait for typing duration
            await new Promise(resolve => setTimeout(resolve, typingDuration));

            // 3. Send Message
            await this.fastify.baileys.sendMessage(
                link.sourceSessionId.toString(),
                link.targetSession.phoneNumber,
                messageText,
            );

            // 4. Send Paused Presence
            await this.fastify.baileys.sendPresenceUpdate(
                link.sourceSessionId.toString(),
                link.targetSession.phoneNumber,
                'paused'
            );

            console.log(
                `[Warming] Session ${link.sourceSessionId} sent msg to ${link.targetSessionId} (${messagesRemaining} left in turn): "${messageText.substring(0, 20)}..."`,
            );
        } catch (e) {
            console.error(`[Warming] Failed to send message for link ${linkId}:`, e);
        }

        // Update state
        const nextIndex = messageIndex + 1;
        messagesRemaining--;

        let nextDelay = 0;
        if (messagesRemaining > 0) {
            // Continuation of burst -> Short Delay
            nextDelay = this.calculateDelay(minTyping, maxTyping);
        } else {
            // End of burst -> Long Delay
            nextDelay = this.calculateDelay(minInterval, maxInterval);
        }

        const nextScheduled = new Date(Date.now() + nextDelay).toISOString();

        await this.fastify.db
            .update(links)
            .set({
                config: {
                    ...config,
                    nextMessageIndex: nextIndex,
                    lastInteractionTime: new Date().toISOString(),
                    nextInteractionScheduled: nextScheduled,
                    messagesRemainingInTurn: messagesRemaining
                },
            })
            .where(eq(links.id, linkId));

        // Re-schedule
        await this.scheduleWarmingMessage(linkId, nextDelay);
    }
}
