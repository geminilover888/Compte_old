import "dotenv/config";
import Fastify from "fastify";
import dbPlugin from "../src/plugins/db";

async function main() {
    console.log("Checking Proxy Configurations...");
    const fastify = Fastify();
    await fastify.register(dbPlugin);
    await fastify.ready();

    const sessions = await fastify.db.query.sessions.findMany();

    console.log(`Found ${sessions.length} sessions.`);
    for (const session of sessions) {
        const proxy = session.proxy;
        if (proxy) {
            console.log(`[Session ${session.id}] Proxy Assigned: ${proxy.host} (User: ...${proxy.username?.slice(-10)})`);
        } else {
            console.log(`[Session ${session.id}] No Proxy Assigned.`);
        }
    }

    process.exit(0);
}

main().catch(console.error);
