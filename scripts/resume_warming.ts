import { drizzle } from "drizzle-orm/node-postgres";
import { Client } from "pg";
import { Queue } from "bullmq";
import IORedis from "ioredis";
import * as dotenv from "dotenv";
import { links } from "../src/db/schema";

dotenv.config();

async function main() {
    console.log("Resuming warming interactions...");

    // 1. DB Connection
    const client = new Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    const db = drizzle(client);

    // 2. Redis Connection
    const redisConnection = new IORedis(process.env.REDIS_URL!, { maxRetriesPerRequest: null });
    const queue = new Queue("session-actions", { connection: redisConnection });

    // 3. Fetch all Links
    // In a real scenario, we might want to filter by active sessions?
    // But generally, we can just kickstart all. The service checks availability before sending.
    const allLinks = await db.select().from(links);
    console.log(`Found ${allLinks.length} links.`);

    let count = 0;
    for (const link of allLinks) {
        // Schedule immediately (or with slight random delay to avoid thundering herd)
        const delay = Math.floor(Math.random() * 10000); // 0-10s
        await queue.add("warmingMessage", { linkId: link.id }, { delay });
        count++;
    }

    console.log(`Scheduled ${count} jobs.`);

    await client.end();
    await queue.close();
    await redisConnection.quit();
}

main().catch(console.error);
