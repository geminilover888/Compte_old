import "dotenv/config";
import Fastify from "fastify";
import dbPlugin from "../src/plugins/db";
import redisPlugin from "../src/plugins/redis";
import { WarmingService } from "../src/services/warming-service";
import { sessions, users, links, authentications } from "../src/db/schema";
import { eq } from "drizzle-orm";

async function main() {
    console.log("Starting Warming Flow Debug...");
    const fastify = Fastify();
    await fastify.register(dbPlugin);
    await fastify.register(redisPlugin);

    // Mock Baileys
    const warmingService = new WarmingService(fastify);
    const mockBaileys = {
        sendMessage: async (sessionId: string, to: string, text: string) => {
            console.log(`[MOCK] sendMessage: Session ${sessionId} -> ${to}: "${text.substring(0, 10)}..."`);
        },
        warmingService: warmingService
    };
    fastify.decorate("baileys", mockBaileys);

    await fastify.ready();

    // 1. Create Test Data
    const hash = Date.now().toString();
    const [user] = await fastify.db.insert(users).values({ username: `debug_${hash}`, passwordHash: "x", role: "admin" }).returning();

    // Create 2 sessions
    const [sA] = await fastify.db.insert(sessions).values({
        ownerId: user.id, fingerprint: "debug", isActive: true, isConnected: true, isOwned: true, phoneNumber: `A_${hash}`
    }).returning();
    const [sB] = await fastify.db.insert(sessions).values({
        ownerId: user.id, fingerprint: "debug", isActive: true, isConnected: true, isOwned: true, phoneNumber: `B_${hash}`
    }).returning();

    // Insert Auth
    await fastify.db.insert(authentications).values([
        { sessionId: sA.id, key: "creds", value: {} },
        { sessionId: sB.id, key: "creds", value: {} }
    ]);

    console.log(`Sessions Created: A=${sA.id}, B=${sB.id}`);

    // 2. Trigger Connection for A
    console.log("Connecting Session A...");
    await warmingService.onSessionConnected(sA.id.toString());

    // This should create Link A->B and B->A, and schedule both.

    // 3. Monitor for 30 seconds
    console.log("Monitoring flow for 30s...");
    await new Promise(resolve => setTimeout(resolve, 30000));

    // 4. Check Links state
    const linkAB = await fastify.db.query.links.findFirst({
        where: (l, { and, eq }) => and(eq(l.sourceSessionId, sA.id), eq(l.targetSessionId, sB.id))
    });
    const linkBA = await fastify.db.query.links.findFirst({
        where: (l, { and, eq }) => and(eq(l.sourceSessionId, sB.id), eq(l.targetSessionId, sA.id))
    });

    console.log("\n--- Final Link States ---");
    console.log(`Link A->B (ID ${linkAB?.id}): Scheduled=${(linkAB?.config as any)?.nextInteractionScheduled}, Remaining=${(linkAB?.config as any)?.messagesRemainingInTurn}`);
    console.log(`Link B->A (ID ${linkBA?.id}): Scheduled=${(linkBA?.config as any)?.nextInteractionScheduled}, Remaining=${(linkBA?.config as any)?.messagesRemainingInTurn}`);

    // Cleanup
    try {
        await fastify.db.delete(links).where(eq(links.sourceSessionId, sA.id));
        await fastify.db.delete(links).where(eq(links.sourceSessionId, sB.id));
        await fastify.db.delete(authentications).where(eq(authentications.sessionId, sA.id));
        await fastify.db.delete(authentications).where(eq(authentications.sessionId, sB.id));
        await fastify.db.delete(sessions).where(eq(sessions.id, sA.id));
        await fastify.db.delete(sessions).where(eq(sessions.id, sB.id));
        await fastify.db.delete(users).where(eq(users.id, user.id));
    } catch (e) {
        console.error("Cleanup failed:", e);
    }

    process.exit(0);
}

main().catch(console.error);
