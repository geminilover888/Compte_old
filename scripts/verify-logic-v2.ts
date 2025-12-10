import "dotenv/config";
import Fastify from "fastify";
import dbPlugin from "../src/plugins/db";
import { WarmingService } from "../src/services/warming-service";
import { sessions, users, links } from "../src/db/schema";
import { eq } from "drizzle-orm";
import messages from "../src/data/messages.json";

async function main() {
    console.log("Starting Logic Verification V2...");

    console.log(`Loaded messages: ${messages.length}`);
    if (messages.length === 0) {
        console.error("ERROR: No messages loaded!");
        process.exit(1);
    }

    const fastify = Fastify();
    await fastify.register(dbPlugin);

    const warmingService = new WarmingService(fastify);

    // Mock Baileys
    fastify.decorate("baileys", {
        sendMessage: async (sid: string, to: string, text: string) => {
            console.log(`[MOCK] sendMessage: "${text.substring(0, 10)}..."`);
        },
        warmingService: warmingService
    });

    // Mock Queue
    fastify.decorate("queue", {
        add: async (name: string, data: any, opts: any) => {
            console.log(`[MOCK] Queue add: ${name} delay=${opts.delay}`);
        }
    });

    await fastify.ready();

    // Create Test Data
    const hash = Date.now().toString();
    const [user] = await fastify.db.insert(users).values({ username: `verify2_${hash}`, passwordHash: "x", role: "admin" }).returning();
    const [sA] = await fastify.db.insert(sessions).values({ ownerId: user.id, fingerprint: "test", isActive: true, isConnected: true, isOwned: true, phoneNumber: `A_${hash}` }).returning();
    const [sB] = await fastify.db.insert(sessions).values({ ownerId: user.id, fingerprint: "test", isActive: true, isConnected: true, isOwned: true, phoneNumber: `B_${hash}` }).returning();

    // Insert Link
    const [link] = await fastify.db.insert(links).values({
        sourceSessionId: sA.id,
        targetSessionId: sB.id,
        linkType: "dm",
        config: {
            interactionStrength: 1,
            nextInteractionScheduled: new Date().toISOString(),
            nextMessageIndex: 999999, // Test Modulo
            messagesRemainingInTurn: 0
        }
    }).returning();

    console.log(`Processing Link ${link.id}...`);
    try {
        await warmingService.processWarmingMessage(link.id);
    } catch (e) {
        console.error("Error processing message:", e);
    }

    // Cleanup
    try {
        await fastify.db.delete(links).where(eq(links.id, link.id));
        await fastify.db.delete(sessions).where(eq(sessions.id, sA.id));
        await fastify.db.delete(sessions).where(eq(sessions.id, sB.id));
        await fastify.db.delete(users).where(eq(users.id, user.id));
    } catch (e) {
        console.error("Cleanup error:", e);
    }

    console.log("Verification V2 Complete.");
    process.exit(0);
}

main().catch(console.error);
