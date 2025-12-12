
import { Client } from "pg";
import * as dotenv from "dotenv";

dotenv.config();

async function migrate() {
    const client = new Client({
        connectionString: process.env.DATABASE_URL,
    });

    await client.connect();

    console.log("Applying migration 0008...");
    try {
        await client.query(`ALTER TABLE "global_config" DROP COLUMN "max_messages_per_turn";`);
        console.log("Dropped column max_messages_per_turn");
    } catch (e) {
        console.error("Error dropping column:", e);
    }

    await client.end();
}

migrate().catch(console.error);
