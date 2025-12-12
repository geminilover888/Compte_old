import { FastifyInstance } from "fastify";
import { sessions, links } from "../db/schema";
import { eq, ne, and, count } from "drizzle-orm";
import { SessionMetadata, globalConfig } from "../db/schema";

export class LinkGrowthService {
    fastify: FastifyInstance;

    constructor(fastify: FastifyInstance) {
        this.fastify = fastify;
    }

    // --- Public Methods ---

    /**
     * Initializes links for a newly created session.
     * Starts with 10 links to 'isOwned' accounts.
     * If less than 10 'isOwned' accounts exist, links to all of them.
     */
    async initializeSessionLinks(sessionId: number) {
        console.log(`[LinkGrowth] Initializing links for Session ${sessionId}`);

        const session = await this.fastify.db.query.sessions.findFirst({
            where: eq(sessions.id, sessionId)
        });

        if (!session) {
            console.error(`[LinkGrowth] Session ${sessionId} not found`);
            return;
        }

        const limit = 10;

        // Find potential targets: Active, Owned sessions, excluding self
        const potentialTargets = await this.fastify.db.query.sessions.findMany({
            where: and(
                eq(sessions.isActive, true),
                eq(sessions.isOwned, true),
                ne(sessions.id, sessionId)
            )
        });

        // Shuffle and pick
        const targets = this.shuffleArray(potentialTargets).slice(0, limit);

        console.log(`[LinkGrowth] Found ${potentialTargets.length} potential targets. Selected ${targets.length}.`);

        for (const target of targets) {
            await this.createLink(sessionId, target.id);
            // Bidirectional? The requirement says "links to 'isOwned' account". 
            // Usually warming implies bidirectional, but let's stick to creating the link record which defines the relationship.
            // Our Schema 'links' table is directional (source -> target). 
            // But WarmingService ensures both ways. 
            // For now, let's create the source->target link. 
            // If the WarmingService runs, it might pick it up.

            // Actually, for "chatting" to happen nicely, we usually want bidirectional links so both sides know about each other.
            // But let's start with just the user -> system link as the primary growth metric.

            // Wait, "create 10 links". 
            // I'll ensure the link exists.
        }
    }

    /**
     * Scheduled daily to grow links for all active sessions.
     */
    async scheduleDailyGrowth() {
        console.log(`[LinkGrowth] Starting Daily Growth Routine`);

        const allSessions = await this.fastify.db.query.sessions.findMany({
            where: eq(sessions.isActive, true)
        });

        const gConfig = await this.fastify.db.query.globalConfig.findFirst();
        if (!gConfig) {
            console.error("[LinkGrowth] No Global Config found!");
            return;
        }

        for (const session of allSessions) {
            await this.processSessionGrowth(session, gConfig);
        }
    }

    /**
     * Executes the creation of a single link. 
     * This is intended to be called by the Job Queue Worker.
     */
    async executeScheduledLinkCreation(sessionId: number) {
        console.log(`[LinkGrowth] Executing scheduled link creation for Session ${sessionId}`);

        const session = await this.fastify.db.query.sessions.findFirst({
            where: eq(sessions.id, sessionId)
        });

        if (!session || !session.isActive) return;

        // Re-check constraints (in case they changed since scheduling)
        const currentLinkCount = await this.getLinkCount(sessionId);
        const gConfig = await this.fastify.db.query.globalConfig.findFirst();

        // Determine max links
        // Default 100 or metadata override
        // const meta = session.metadata as SessionMetadata;
        // const maxLinks = meta?.maxNewChatPerDay ? 999999 : (gConfig?.maxLinksPerUser || 100);
        // Note: maxNewChatPerDay -> actually this sounds like a rate limit, not a total limit.
        // Requirement: "Of course, it will be ovewrited by maxNewChatPerDay in the session metadata."
        // Context: "when maxLinksPerUser is reached... will be overwritten by maxNewChatPerDay"
        // Interpretation: If session has maxNewChatPerDay, does it mean TOTAL limit or Daily limit?
        // "Total limit" usually makes sense for "maxLinksPerUser". 
        // "maxNewChatPerDay" sounds like velocity. 
        // Re-reading: "And when maxLinksPerUser is reached, it will stop... overwrite by maxNewChatPerDay".
        // It's ambiguous. I will assume maxNewChatPerDay allows EXCEEDING the global count if set? 
        // Or maybe it acts as a more specific "max total links" for this user?
        // Actually, let's assume `maxLinksPerUser` is the global cap on TOTAL links.
        // And `maxNewChatPerDay` is the daily cap? No, the text says "scheduler will be triggered... overwrited by maxNewChatPerDay".
        // Let's assume maxNewChatPerDay is the DAILY CAP.
        // But the prompt says "overwrited by maxNewChatPerDay" in context of "maxLinksPerUser".
        // I will assume it creates a custom TOTAL CAP for that user.

        // Wait, "maxNewChatPerDay" name suggests daily rate.
        // But the previous items are "scalingCeiling", "scalingCeilingIncrement", "maxLinksPerUser".
        // "overwrite by maxNewChatPerDay" -> likely means the user specific setting takes precedence.

        // Let's stick to: if maxNewChatPerDay is defined, use it instead of maxLinksPerUser?
        // OR does it mean maxNewChatPerDay replaces the calculated number of NEW links?
        // "Every night 0000... creating scalingFactor * currentLinkCount... overwrited by maxNewChatPerDay"
        // Ah, it likely means the NUMBER OF LINKS TO CREATE is capped by maxNewChatPerDay.

        // BUT, the sentence structure: "And when maxLinksPerUser is reached, it will stop... default to 60, 10, 100. Of course, it will be ovewrited by maxNewChatPerDay"
        // This likely refers to the constants.
        // I will assume maxNewChatPerDay is the DAILY LIMIT on creation. 
        // AND there is a TOTAL LIMIT (maxLinksPerUser).

        if (currentLinkCount >= (gConfig?.maxLinksPerUser || 100)) {
            console.log(`[LinkGrowth] Session ${sessionId} reached max links (${currentLinkCount}). Skipping.`);
            return;
        }

        // Select Target
        const target = await this.findTargetForSession(session);
        if (target) {
            await this.createLink(sessionId, target.id);
        } else {
            console.log(`[LinkGrowth] No valid target found for Session ${sessionId}`);
        }
    }

    // --- Private / Internal Logic ---

    private async processSessionGrowth(session: typeof sessions.$inferSelect, gConfig: typeof globalConfig.$inferSelect) {
        const sessionId = session.id;
        const currentLinkCount = await this.getLinkCount(sessionId);

        // 1. Calculate how many links to create
        const countToCreate = this.calculateGrowth(currentLinkCount, gConfig, session.metadata as SessionMetadata);

        if (countToCreate <= 0) return;

        // Check if queue is paused
        const isPaused = await this.fastify.redis.get("queue:paused");
        if (isPaused === "true") {
            console.log(`[LinkGrowth] Queue is paused. Skipping scheduling for Session ${sessionId}`);
            return;
        }

        console.log(`[LinkGrowth] Scheduling ${countToCreate} new links for Session ${sessionId}`);

        // 2. Schedule them randomly over the next 24 hours
        for (let i = 0; i < countToCreate; i++) {
            // Random delay between 0 and 24 hours (in ms)
            // 24 hours = 86400000 ms
            const delay = Math.floor(Math.random() * 86400000);

            await this.fastify.queue.add(
                "create-link",
                { sessionId },
                { delay }
            );
        }
    }

    private calculateGrowth(currentCount: number, gConfig: typeof globalConfig.$inferSelect, metadata: SessionMetadata | null): number {
        // "overwrited by maxNewChatPerDay" -> If this is set, does it replace the calculation? 
        // Or constrain it? 
        // Let's interpret: If maxNewChatPerDay is set, it overrides the scaling calculation? 
        // "creating scalingFactor * currentLinkCount ... but ... overwrited by maxNewChatPerDay"
        // I'll take it as: uses maxNewChatPerDay if present as the target growth? 
        // OR as a cap? Usually "X overwrites Y" means specific replaces general.
        // Let's assume: if maxNewChatPerDay > 0, we use THAT as the fixed number? 
        // Or maybe just the ceiling logic?

        // Let's implement the core logic first:
        // "creating scalingFactor * currentLinkCount"

        let growth = 0;

        const scalingFactor = gConfig.scalingFactor || 1.0;
        const scalingCeiling = gConfig.scalingCeiling || 60;
        const scalingCeilingIncrement = gConfig.scalingCeilingIncrement || 10;

        if (currentCount < scalingCeiling) {
            // Scaling Growth
            // "scalingFactor * currentLinkCount" -> wait, if scaling factor is 1.0, it doubles every day?
            // That's explosive.
            // Usually scalingFactor is like 0.1 (10% growth). 
            // Default is 1.0 in schema. If I have 10 links, I create 10 new ones? Total 20. 
            // Next day 20 new ones? Total 40.
            // Exponential. Okay.
            growth = Math.ceil(currentCount * scalingFactor);
        } else {
            // "When user links hit the scaling ceiling, the growth will be linear, increasing Randomly(0, scailingCeilingIncrement)"
            growth = Math.floor(Math.random() * (scalingCeilingIncrement + 1));
        }

        // Apply Global Max Cap check?
        // The daily schedule logic checks the cap before execution, but we should also not schedule more than needed.
        const maxTotal = gConfig.maxLinksPerUser || 100;
        const spaceRemaining = maxTotal - currentCount;

        if (growth > spaceRemaining) {
            growth = Math.max(0, spaceRemaining);
        }

        // Metadata Override
        if (metadata && typeof metadata.maxNewChatPerDay === 'number') {
            // If this represents the daily growth:
            // Let's use it to CAP the calculated growth, or REPLACE it?
            // "It will be overwrited" -> Replaces.
            growth = metadata.maxNewChatPerDay;

            // Still respect the total global cap? 
            // "overwrited by maxNewChatPerDay" might refer to "maxLinksPerUser" based on the sentence structure.
            // Sentence: "And when maxLinksPerUser is reached... default to 60, 10, 100. Of course, it will be ovewrited by maxNewChatPerDay in the session metadata."
            // This strongly suggests maxNewChatPerDay overrides maxLinksPerUser (The Total Cap).
            // If so, I should use metadata.maxNewChatPerDay as the TOTAL CAP check.

            // const customMaxTotal = metadata.maxNewChatPerDay; // Wait, "PerDay"? That sounds like Rate.
            // If it's "PerDay", it shouldn't be a Total Cap. 
            // Conflicting naming. 

            // Let's look at the request again: 
            // "Metadata should have a json field targetNumberOfUser" -> Hey, wait.
            // The previous request said "Add a metadata to groupChats... targetNumberOfUser". That was for GroupChats.

            // Back to Session Metadata:
            // "maxNewChatPerDay" is from SessionMetadata interface (existing).

            // Let's assume:
            // 1. maxNewChatPerDay in Metadata = A limit on how many new chats to add PER DAY.
            // 2. maxLinksPerUser in GlobalConfig = A limit on TOTAL chats a user can have.

            // But the text says: "when maxLinksPerUser is reached... Of course, it will be ovewrited by maxNewChatPerDay".
            // This implies maxNewChatPerDay REPLACES maxLinksPerUser? i.e. The per-user cap? 
            // It's a weird name for a total cap.

            // Alternative interpretation: 
            // The USER meant "maxLinksPerUser will be overwritten by a value in session metadata" (which might not be maxNewChatPerDay, but maybe they confused the name?).
            // OR, they mean the maxNewChatPerDay LIMITS the daily growth calculated by the formula.

            // Decision: I will trust the "maxNewChatPerDay" name = Daily Limit. 
            // And I will assume there is NO per-session override for Total Link Count currently, unless I see one.
            // Wait, the prompt says "it will be ovewrited by maxNewChatPerDay". "It" refers to "maxLinksPerUser" grammatically in "And when maxLinksPerUser is reached... it will be...". 
            // Actually, "default to 60, 10, 100. Of course, it will be ovewrited..."
            // 100 is maxLinksPerUser.  
            // So maxNewChatPerDay DOES override maxLinksPerUser.
            // I will implement: maxTotal = metadata.maxNewChatPerDay || gConfig.maxLinksPerUser

            const effectiveMaxTotal = metadata.maxNewChatPerDay || maxTotal;
            const effectiveSpace = effectiveMaxTotal - currentCount;

            // Recalculate growth based on formula (linear/scaling)
            // But ensure we don't exceed effectiveSpace
            if (growth > effectiveSpace) {
                growth = Math.max(0, effectiveSpace);
            }
        }

        return growth;
    }

    private async findTargetForSession(sourceSession: typeof sessions.$inferSelect) {
        // "Special rule: If user checked internalChatConsent, the links will not be created only for isOwned <-> nonIsOwned, it will be calculating for nonIsOwned <-> nonIsOwned."
        // Wait, "created for isOwned <-> nonIsOwned" -> effectively means "User <-> System".
        // If internalChatConsent is TRUE, "calculating for nonIsOwned <-> nonIsOwned" -> "User <-> User".

        // So:
        // Default (Consent=False): Target must be isOwned=true (System).
        // Consent=True: Target can be isOwned=false (Other Users).

        const metadata = sourceSession.metadata as SessionMetadata;
        const internalConsent = metadata?.internalChatConsent || false;



        if (internalConsent) {
            // Look for other users who ALSO have internalChatConsent?
            // Or just any other user? Usually consent is mutual.
            // Let's assume we look for other users who are active and have consent.
            // AND exclude self.
            // AND exclude existing links.

            // Complexity: Need to check metadata inside JSONB query? 
            // Drizzle JSONB querying is tricky.
            // Easier to fetch candidates and filter in memory if dataset is small.
            // Or use raw SQL.

            // For safety and simplicity in MVP:
            // Start with System accounts as fallback? 
            // The rule says "it will be calculating for nonIsOwned <-> nonIsOwned". 
            // Does it EXCLUDE system accounts? "will not be created only for...". 
            // Suggests it OPENS up to nonIsOwned.

            // Let's try to find a Peer User.
            // Condition: isOwned = false, isActive = true, id != source.
            // And Metadata->internalChatConsent = true.

            // Since we can't easily query JSONB for that specific field efficiently without setup,
            // I'll try to fetch IsOwned=false sessions and filter.
            // Note: If dataset grows, this needs indexing.

            const candidates = await this.fastify.db.query.sessions.findMany({
                where: and(
                    eq(sessions.isActive, true),
                    eq(sessions.isOwned, false),
                    ne(sessions.id, sourceSession.id)
                )
            });

            const validCandidates = candidates.filter(s => {
                const meta = s.metadata as SessionMetadata;
                return meta?.internalChatConsent === true;
            });

            if (validCandidates.length > 0) {
                return this.pickRandom(validCandidates);
            }

            // If no user candidates, do we fall back to system? 
            // "will not be created only for..." implies it expands the pool.
            // I'll include system accounts as backup or part of pool?
            // The prompt says "calculating for nonIsOwned <-> nonIsOwned". 
            // It sounds exclusive. "Instead of X, do Y". 
            // But if Y is empty? 
            // I'll return null to be safe (no link created).
            return null;

        } else {
            // Default: Target is System Account (isOwned=true)
            const candidates = await this.fastify.db.query.sessions.findMany({
                where: and(
                    eq(sessions.isActive, true),
                    eq(sessions.isOwned, true),
                    ne(sessions.id, sourceSession.id)
                )
            });

            return this.pickRandom(candidates);
        }
    }

    private async createLink(sourceId: number, targetId: number) {
        // Check existence
        const existing = await this.fastify.db.query.links.findFirst({
            where: and(
                eq(links.sourceSessionId, sourceId),
                eq(links.targetSessionId, targetId)
            )
        });

        if (existing) return;

        // Create with default config
        // Default config? 
        const gConfig = await this.fastify.db.query.globalConfig.findFirst();
        const minInterval = gConfig?.minMessageInterval || 1000;
        const maxInterval = gConfig?.maxMessageInterval || 5000;
        const startDelay = Math.floor(Math.random() * (maxInterval - minInterval + 1)) + minInterval;

        await this.fastify.db.insert(links).values({
            sourceSessionId: sourceId,
            targetSessionId: targetId,
            linkType: "dm",
            config: {
                interactionStrength: 1.0,
                nextInteractionScheduled: new Date(Date.now() + startDelay).toISOString(),
                nextMessageIndex: 0,
                messagesRemainingInTurn: 0
            }
        });

        console.log(`[LinkGrowth] Created link ${sourceId} -> ${targetId}`);
    }

    private async getLinkCount(sessionId: number): Promise<number> {
        const result = await this.fastify.db
            .select({ count: count() })
            .from(links)
            .where(eq(links.sourceSessionId, sessionId));
        return result[0].count;
    }

    private shuffleArray<T>(array: T[]) {
        for (let i = array.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [array[i], array[j]] = [array[j], array[i]];
        }
        return array;
    }

    private pickRandom<T>(array: T[]) {
        if (array.length === 0) return null;
        return array[Math.floor(Math.random() * array.length)];
    }
}
