import "dotenv/config";
import Fastify from "fastify";
import dbPlugin from "../src/plugins/db";
import { sessions, users, links, authentications } from "../src/db/schema";
import { eq, and } from "drizzle-orm";
// Mock Baileys Service type for testing
import { BaileysService } from "../src/services/baileys-service";

async function main() {
    console.log("Starting verification...");
    const fastify = Fastify();
    await fastify.register(dbPlugin);

    // We need to initialize full service or at least the logic we want to test.
    // However, BaileysService relies on socket which we can't easily mock purely in integration test without mocking the library.
    // Instead, I'll test the side effects in DB.

    // Actually, I can instantiate the REAL BaileysService but ensure makeWASocket is mocked or handled?
    // It's easier to manually operate the DB logic if we just want to verify "removeSessionData" DB cleanup.
    // But "stopSession" involves memory map.

    // Let's create a partial mock of BaileysService that behaves like the real one but mocks the socket/warming
    const mockSocket = {
        end: () => console.log("[Mock] Socket ended"),
        ev: {
            removeAllListeners: () => console.log("[Mock] Listeners removed")
        }
    };

    const mockWarming = {
        onSessionConnected: async () => { },
        ensureLink: async () => { }
    };

    const service = new BaileysService(fastify);
    service.warmingService = mockWarming as any;

    // Inject mock socket for testing stopSession
    const testId = "999999";
    service.sessions.set(testId, {
        sessionId: testId,
        socket: mockSocket as any,
        connectionState: { connection: "open" }
    });

    await fastify.ready();

    // 1. Setup Test Data
    console.log("Creating test data...");

    // Session
    await fastify.db.insert(sessions).values({
        id: parseInt(testId),
        ownerId: 1, // Assume user 1 exists or use a test user
        phoneNumber: "999999",
        fingerprint: "test",
        isActive: true,
        isConnected: true
    }).onConflictDoNothing(); // Ensure exists

    // Dummy Target Session
    await fastify.db.insert(sessions).values({
        id: 1,
        ownerId: 1,
        phoneNumber: "888888",
        fingerprint: "test_target",
        isActive: true,
        isConnected: false
    }).onConflictDoNothing();

    // Auth
    await fastify.db.insert(authentications).values({
        sessionId: parseInt(testId),
        key: "creds",
        value: {}
    }).onConflictDoNothing();

    // Links (Source)
    await fastify.db.insert(links).values({
        sourceSessionId: parseInt(testId),
        targetSessionId: 1, // dummy
        linkType: "dm",
        config: {
            interactionStrength: 0.5,
            nextInteractionScheduled: new Date().toISOString(),
            nextMessageIndex: 0
        }
    }).onConflictDoNothing();

    console.log("Test data created.");

    // 2. Test Stop Session (Disconnect)
    console.log("Testing stopSession...");
    await service.stopSession(testId);

    // Verify DB state
    const sessionAfterStop = await fastify.db.query.sessions.findFirst({
        where: eq(sessions.id, parseInt(testId))
    });
    console.log(`Session Active: ${sessionAfterStop?.isActive}, Connected: ${sessionAfterStop?.isConnected}`);

    if (sessionAfterStop?.isActive !== false || sessionAfterStop?.isConnected !== false) {
        console.error("FAILED: Session should be inactive and disconnected.");
    } else {
        console.log("PASSED: stopSession updated DB correctly.");
    }

    // Verify Memory
    if (service.sessions.has(testId)) {
        console.error("FAILED: Session should be removed from memory.");
    } else {
        console.log("PASSED: Session removed from memory.");
    }

    // 3. Test Remove Session Data
    console.log("Testing removeSessionData...");

    // Re-insert data to test cleanup (session was kept in DB by stopSession)
    await fastify.db.insert(authentications).values({
        sessionId: parseInt(testId),
        key: "creds",
        value: {}
    }).onConflictDoNothing();

    // Re-insert link (stopSession doesn't delete links)

    await service.removeSessionData(testId);

    const sessionAfterRemove = await fastify.db.query.sessions.findFirst({
        where: eq(sessions.id, parseInt(testId))
    });

    const authAfterRemove = await fastify.db.query.authentications.findFirst({
        where: eq(authentications.sessionId, parseInt(testId))
    });

    const linksAfterRemove = await fastify.db.query.links.findFirst({
        where: eq(links.sourceSessionId, parseInt(testId))
    });

    if (!sessionAfterRemove && !authAfterRemove && !linksAfterRemove) {
        console.log("PASSED: All data cleaned up.");
    } else {
        console.error("FAILED: Data remains.", { sessionAfterRemove, authAfterRemove, linksAfterRemove });
    }

    process.exit(0);
}

main().catch(console.error);
