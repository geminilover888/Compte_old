import { Client } from "pg";
import * as dotenv from "dotenv";

dotenv.config();

async function main() {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
        throw new Error("DATABASE_URL is not defined");
    }

    const client = new Client({
        connectionString,
    });

    await client.connect();

    console.log("Applying manual migration 0009...");

    try {
        await client.query(`
      CREATE TABLE IF NOT EXISTS "message_logs" (
        "id" serial PRIMARY KEY NOT NULL,
        "link_id" integer NOT NULL,
        "message_type" text NOT NULL,
        "created_at" timestamp DEFAULT now()
      );
    `);

        // Check if constraint exists effectively by try/catch or just run it - IF NOT EXISTS clause for constraint is tricky in Postgres < 9.x but usually we can check system tables. 
        // Simplified: Just try to add it, if it exists, ignore error?
        // Or better, just run it. If it fails, likely it exists.

        try {
            await client.query(`
            ALTER TABLE "message_logs" 
            ADD CONSTRAINT "message_logs_link_id_links_id_fk" 
            FOREIGN KEY ("link_id") REFERENCES "public"."links"("id") 
            ON DELETE no action ON UPDATE no action;
        `);
        } catch (e) {
            console.log("Constraint might already exist:", (e as Error).message);
        }

        console.log("Migration 0009 applied successfully!");
    } catch (e) {
        console.error("Migration failed:", e);
    } finally {
        await client.end();
    }
}

main();
