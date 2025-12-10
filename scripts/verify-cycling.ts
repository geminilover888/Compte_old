import "dotenv/config";
import Fastify from "fastify";
import dbPlugin from "../src/plugins/db";
import redisPlugin from "../src/plugins/redis";
import { WarmingService } from "../src/services/warming-service";
import { sessions, users, links, authentications } from "../src/db/schema";
import { eq, and } from "drizzle-orm";

async function main() {
    console.log("Starting cycling verification...");
    const fastify = Fastify();
    await fastify.register(dbPlugin);
    await fastify.register(redisPlugin);

    // Mock Baileys
    const warmingService = new WarmingService(fastify);
    const mockBaileys = {
        sendMessage: async (sessionId: string, to: string, text: string) => {
            console.log(`[MOCK] sendMessage called for session ${sessionId} to ${to}: "${text}"`);
        },
        warmingService: warmingService
    };
    fastify.decorate("baileys", mockBaileys);

    await fastify.ready();

    // 1. Create Test User
    const [testUser] = await fastify.db.insert(users).values({
        username: "test_cycling_" + Date.now(),
        passwordHash: "hash",
        role: "admin"
    }).returning();

    // 2. Create Test Sessions (Active, Connected)
    const [s1] = await fastify.db.insert(sessions).values({
        ownerId: testUser.id,
        fingerprint: "test",
        isActive: true,
        isConnected: true,
        isOwned: true,
        phoneNumber: "C1_" + Date.now(),
    }).returning();

    const [s2] = await fastify.db.insert(sessions).values({
        ownerId: testUser.id,
        fingerprint: "test",
        isActive: true,
        isConnected: true,
        isOwned: true,
        phoneNumber: "C2_" + Date.now(),
    }).returning();

    // Insert Auth for them to be "valid" just in case
    await fastify.db.insert(authentications).values([
        { sessionId: s1.id, key: "creds", value: {} },
        { sessionId: s2.id, key: "creds", value: {} }
    ]);

    console.log(`Created sessions: ${s1.id}, ${s2.id}`);

    // 3. Trigger Connection Logic (Should create links and schedule start)
    console.log("Triggering onSessionConnected for S1...");
    await warmingService.onSessionConnected(s1.id.toString());

    // Wait for initial link creation & job scheduling
    // Job scheduled with random delay (1-5s default).

    console.log("Waiting for burst logic to execute...");
    // We will wait 15 seconds to see multiple messages (turns/bursts)
    await new Promise(resolve => setTimeout(resolve, 20000));

    // 4. Cleanup
    await fastify.db.delete(links).where(eq(links.sourceSessionId, s1.id));
    await fastify.db.delete(links).where(eq(links.sourceSessionId, s2.id));
    await fastify.db.delete(authentications).where(eq(authentications.sessionId, s1.id));
    await fastify.db.delete(authentications).where(eq(authentications.sessionId, s2.id));
    await fastify.db.delete(sessions).where(eq(sessions.ownerId, testUser.id));
    await fastify.db.delete(users).where(eq(users.id, testUser.id));

    console.log("Cleanup done.");
    process.exit(0);
}

main().catch(console.error);
