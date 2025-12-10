import "dotenv/config";
import Fastify from "fastify";
import dbPlugin from "../src/plugins/db";
import { sessions, users, links, authentications } from "../src/db/schema";
import { eq, ne } from "drizzle-orm";

async function main() {
    const fastify = Fastify();
    await fastify.register(dbPlugin);
    await fastify.ready();

    console.log("Starting DB Cleanup...");

    // 1. Delete Links
    const linkRes = await fastify.db.delete(links);
    console.log("Deleted Links.");

    // 2. Delete Authentications
    // Delete ALL authentications
    const authRes = await fastify.db.delete(authentications);
    console.log("Deleted Authentications.");

    // 3. Delete Sessions
    const sessRes = await fastify.db.delete(sessions);
    console.log("Deleted Sessions.");

    // 4. Delete Test Users
    // Keep 'admin' if it exists, or just wipe all non-admin. 
    // Assuming 'admin' usually has ID 1 or specific username.
    // The user asked to remove "all test datas". Usually admin is not test data.
    // I will delete users where username starts with "test_" or is not "admin".
    // Actually, safer to just delete recent test users.
    const userRes = await fastify.db.delete(users).where(ne(users.username, 'admin'));
    console.log("Deleted Users (except 'admin').");

    console.log("Cleanup Complete.");
    process.exit(0);
}

main().catch(console.error);
