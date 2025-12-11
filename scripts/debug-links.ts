import "dotenv/config";
import Fastify from "fastify";
import dbPlugin from "../src/plugins/db";
import { sessions, links } from "../src/db/schema";
import { eq } from "drizzle-orm";

async function main() {
    console.log("--- Debugging Link States ---");
    const fastify = Fastify();
    await fastify.register(dbPlugin);
    await fastify.ready();

    const allSessions = await fastify.db.query.sessions.findMany();
    console.log(`Sessions Total: ${allSessions.length}`);
    allSessions.forEach(s => {
        console.log(`Session ${s.id}: Active=${s.isActive}, Connected=${s.isConnected}, Phone=${s.phoneNumber}`);
    });

    const allLinks = await fastify.db.query.links.findMany();
    console.log(`\nLinks Total: ${allLinks.length}`);
    allLinks.forEach(l => {
        const config = l.config as any;
        console.log(`\nLink ${l.sourceSessionId} -> ${l.targetSessionId}:`);
        console.log(`  Next Scheduled: ${config?.nextInteractionScheduled}`);
        console.log(`  Time Now:       ${new Date().toISOString()}`);
        console.log(`  Diff (ms):      ${new Date(config?.nextInteractionScheduled).getTime() - Date.now()}`);
        console.log(`  Msgs Remaining: ${config?.messagesRemainingInTurn}`);
        console.log(`  Msg Index:      ${config?.nextMessageIndex}`);
    });

    process.exit(0);
}

main().catch(console.error);
