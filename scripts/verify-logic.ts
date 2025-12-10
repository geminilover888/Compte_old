import "dotenv/config";
import Fastify from "fastify";
import dbPlugin from "../src/plugins/db";
import redisPlugin from "../src/plugins/redis";
import { WarmingService } from "../src/services/warming-service";
import { sessions, users, links, authentications } from "../src/db/schema";
import { eq } from "drizzle-orm";

async function main() {
    console.log("Starting Logic Verification...");
    const fastify = Fastify();
    await fastify.register(dbPlugin);

    // We want to test logic without real DB/Redis heavy lifting if possible, or just cleanup strictly.
    // We will verify:
    // 1. Modulo Index
    // 2. 1-Max Burst

    const warmingService = new WarmingService(fastify);

    // Override DB queries with mocks if possible? No, hard to mock drizzle plugin easily here.
    // We'll use real DB but strictly scoped test data.

    const hash = Date.now().toString();
    const [user] = await fastify.db.insert(users).values({ username: `verify_${hash}`, passwordHash: "x", role: "admin" }).returning();
    const [sA] = await fastify.db.insert(sessions).values({ ownerId: user.id, fingerprint: "test", isActive: true, isConnected: true, isOwned: true, phoneNumber: `A_${hash}` }).returning();
    const [sB] = await fastify.db.insert(sessions).values({ ownerId: user.id, fingerprint: "test", isActive: true, isConnected: true, isOwned: true, phoneNumber: `B_${hash}` }).returning();

    // Insert Link manually
    const [link] = await fastify.db.insert(links).values({
        sourceSessionId: sA.id,
        targetSessionId: sB.id,
        linkType: "dm",
        config: {
            interactionStrength: 1,
            nextInteractionScheduled: new Date().toISOString(),
            nextMessageIndex: 999999, // High index to test modulo
            messagesRemainingInTurn: 0
        }
    }).returning();

    // Mock Baileys
    fastify.decorate("baileys", {
        sendMessage: async (sid: string, to: string, text: string) => {
            console.log(`[MOCK] sendMessage: "${text.substring(0, 10)}..."`);
        },
        warmingService: warmingService
    });

    // Decorate queue to prevent actual redis calls but capture intent
    fastify.decorate("queue", {
        add: async (name: string, data: any, opts: any) => {
            console.log(`[MOCK] Queue add: ${name} delay=${opts.delay}`);
        }
    });

    console.log("Processing message with High Index...");
    await warmingService.processWarmingMessage(link.id);

    // Fetch updated link
    const updatedLink = await fastify.db.query.links.findFirst({
        where: eq(links.id, link.id)
    });

    const config = updatedLink?.config as any;
    console.log(`Updated Config: Index=${config.nextMessageIndex}, Rem=${config.messagesRemainingInTurn}`);

    if (config.messagesRemainingInTurn > 0) {
        console.log("SUCCESS: Burst started (Rem > 0)");
    } else {
        console.log("FAILURE: Burst should start (1-max)");
    }

    // Cleanup
    await fastify.db.delete(links).where(eq(links.id, link.id));
    await fastify.db.delete(sessions).where(eq(sessions.id, sA.id));
    await fastify.db.delete(sessions).where(eq(sessions.id, sB.id));
    await fastify.db.delete(users).where(eq(users.id, user.id));

    process.exit(0);
}

main().catch(console.error);
