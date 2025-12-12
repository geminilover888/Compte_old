
import { Client } from "pg";
import * as dotenv from "dotenv";

dotenv.config();

async function migrate() {
    const client = new Client({
        connectionString: process.env.DATABASE_URL,
    });

    await client.connect();

    console.log("Applying migration...");
    // From 0007_add_initial_session_links.sql
    try {
        await client.query(`ALTER TABLE "global_config" ALTER COLUMN "scaling_factor" SET DEFAULT 1.5;`);
        console.log("Updated default for scaling_factor");
    } catch (e) {
        console.error("Error setting default:", e);
    }

    try {
        await client.query(`ALTER TABLE "global_config" ADD COLUMN "initial_session_links" integer DEFAULT 2;`);
        console.log("Added column initial_session_links");
    } catch (e) {
        console.error("Error adding column:", e);
    }

    await client.end();
}

migrate().catch(console.error);
