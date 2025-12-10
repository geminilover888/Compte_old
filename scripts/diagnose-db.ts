import "dotenv/config";
import Fastify from "fastify";
import dbPlugin from "../src/plugins/db";
import { sessions, links, authentications } from "../src/db/schema";
import { count, eq } from "drizzle-orm";

async function main() {
    const fastify = Fastify();
    await fastify.register(dbPlugin);
    await fastify.ready();

    const sessionCount = await fastify.db.select({ count: count() }).from(sessions);
    const linkCount = await fastify.db.select({ count: count() }).from(links);
    const authCount = await fastify.db.select({ count: count() }).from(authentications);

    console.log("--- DB DIAGNOSTICS ---");
    console.log(`Sessions Total: ${sessionCount[0].count}`);
    console.log(`Links Total: ${linkCount[0].count}`);
    console.log(`Authentications Total: ${authCount[0].count}`);

    const allSessions = await fastify.db.query.sessions.findMany();
    console.log("\nSession Details:");
    allSessions.forEach(s => {
        console.log(`- ID: ${s.id}, Phone: ${s.phoneNumber}, Active: ${s.isActive}, Connected: ${s.isConnected}, Fingerprint: ${s.fingerprint}`);
    });

    const allLinks = await fastify.db.query.links.findMany();
    console.log("\nLink Details (Sample):");
    allLinks.forEach(l => {
        console.log(`- Link ID: ${l.id}: ${l.sourceSessionId} -> ${l.targetSessionId}`);
    });

    // Check for orphan links (links where source or target doesn't exist)
    const activeSessionIds = new Set(allSessions.map(s => s.id));
    const orphanLinks = allLinks.filter(l => !activeSessionIds.has(l.sourceSessionId) || (l.targetSessionId && !activeSessionIds.has(l.targetSessionId)));
    console.log(`\nOrphan Links: ${orphanLinks.length}`);
    if (orphanLinks.length > 0) {
        orphanLinks.forEach(l => console.log(`  Orphan Link: ${l.id} (${l.sourceSessionId} -> ${l.targetSessionId})`));
    }

    process.exit(0);
}

main().catch(console.error);
