import "dotenv/config";
import Fastify from "fastify";
import dbPlugin from "../src/plugins/db";
import redisPlugin from "../src/plugins/redis";
// import baileysPlugin from "../src/plugins/baileys"; // Don't use real plugin
import { WarmingService } from "../src/services/warming-service";
import { sessions, users, links } from "../src/db/schema";
import { eq, and } from "drizzle-orm";

async function main() {
    const fastify = Fastify();
    await fastify.register(dbPlugin);
    await fastify.register(redisPlugin);

    // Mock Baileys Service
    const warmingService = new WarmingService(fastify);
    const mockBaileys = {
        sendMessage: async (sessionId: string, to: string, text: string) => {
            console.log(`[MOCK] sendMessage called for session ${sessionId} to ${to}: "${text}"`);
        },
        warmingService: warmingService
    };

    fastify.decorate("baileys", mockBaileys);

    await fastify.ready();

    console.log("DB connected");

    // 1. Create Test User
    const [testUser] = await fastify.db.insert(users).values({
        username: "test_warming_user_" + Date.now(),
        passwordHash: "hash",
        role: "admin"
    }).returning();

    // 2. Create Test Sessions
    const [session1] = await fastify.db.insert(sessions).values({
        ownerId: testUser.id,
        fingerprint: "test",
        isActive: true,
        isConnected: true, // Ensure connected
        isOwned: true,
        phoneNumber: "111111" + Date.now(),
    }).returning();

    const [session2] = await fastify.db.insert(sessions).values({
        ownerId: testUser.id,
        fingerprint: "test",
        isActive: true,
        isConnected: true, // Ensure connected
        isOwned: true,
        phoneNumber: "222222" + Date.now(),
    }).returning();

    console.log(`Created sessions: ${session1.id}, ${session2.id}`);

    // 3. Run Warming Logic for Session 1
    console.log("Running warming logic for Session 1...");
    await warmingService.onSessionConnected(session1.id.toString());

    // 4. Verify Link Creation
    const link = await fastify.db.query.links.findFirst({
        where: and(
            eq(links.sourceSessionId, session1.id),
            eq(links.targetSessionId, session2.id)
        )
    });

    if (link) {
        console.log("SUCCESS: Link created successfully!");
        console.log(link);
    } else {
        console.error("FAILURE: Link was not created.");
    }

    // 5. Wait for Redis Worker to process message
    console.log("Waiting for message 1...");
    await new Promise(resolve => setTimeout(resolve, 3000));

    // 6. Simulate Disconnect
    console.log("Simulating disconnect of Session 2...");
    await fastify.db.update(sessions).set({ isConnected: false }).where(eq(sessions.id, session2.id));

    // Inject disconnected state into mock? 
    // The service reads from DB (in our updated code).
    // But we need to make sure the service's "mock" or "cache" doesn't interfere?
    // Actually, processWarmingMessage queries the DB. So DB update is sufficient.

    console.log("Waiting to ensure NO messages are sent...");
    await new Promise(resolve => setTimeout(resolve, 3000));

    // 7. Simulate Reconnect
    console.log("Simulating reconnect of Session 2...");
    await fastify.db.update(sessions).set({ isConnected: true }).where(eq(sessions.id, session2.id));

    // Trigger onSessionConnected again to resume
    await warmingService.onSessionConnected(session2.id.toString());

    console.log("Waiting for message resume...");
    await new Promise(resolve => setTimeout(resolve, 5000));

    // 8. Cleanup
    if (link) {
        await fastify.db.delete(links).where(eq(links.sourceSessionId, session1.id));
    }
    await fastify.db.delete(sessions).where(eq(sessions.ownerId, testUser.id));
    await fastify.db.delete(users).where(eq(users.id, testUser.id));

    console.log("Cleanup done.");
    process.exit(0);
}

main().catch(console.error);
