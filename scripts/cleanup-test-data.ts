import "dotenv/config";
import Fastify from "fastify";
import dbPlugin from "../src/plugins/db";
import { sessions, users, links, authentications, groupChats } from "../src/db/schema";
import { eq, like, inArray, or } from "drizzle-orm";

async function main() {
    console.log("Starting cleanup...");
    const fastify = Fastify();
    await fastify.register(dbPlugin);
    await fastify.ready();

    // 1. Find Test Users
    const testUsers = await fastify.db.query.users.findMany({
        where: like(users.username, "test_warming_user_%")
    });

    if (testUsers.length === 0) {
        console.log("No test users found.");
        process.exit(0);
    }

    const testUserIds = testUsers.map(u => u.id);
    console.log(`Found ${testUserIds.length} test users.`);

    // 2. Find Sessions for Test Users
    const testSessions = await fastify.db.query.sessions.findMany({
        where: inArray(sessions.ownerId, testUserIds)
    });

    const testSessionIds = testSessions.map(s => s.id);
    console.log(`Found ${testSessionIds.length} sessions for test users.`);

    // 3. Delete Links
    if (testSessionIds.length > 0) {
        await fastify.db.delete(links).where(
            or(
                inArray(links.sourceSessionId, testSessionIds),
                inArray(links.targetSessionId, testSessionIds)
            )
        );
        console.log("Deleted links.");

        await fastify.db.delete(authentications).where(
            inArray(authentications.sessionId, testSessionIds)
        );
        console.log("Deleted authentications.");
    }

    // 4. Delete Sessions
    if (testSessionIds.length > 0) {
        await fastify.db.delete(sessions).where(inArray(sessions.id, testSessionIds));
        console.log("Deleted sessions.");
    }

    // 5. Delete Users
    await fastify.db.delete(users).where(inArray(users.id, testUserIds));
    console.log("Deleted users.");

    console.log("Cleanup complete.");
    process.exit(0);
}

main().catch(console.error);
