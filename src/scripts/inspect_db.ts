

import { Client } from "pg";
import * as dotenv from "dotenv";

dotenv.config();

async function inspect() {
    const client = new Client({
        connectionString: process.env.DATABASE_URL,
    });

    await client.connect();

    const res = await client.query(`
    SELECT column_name, data_type 
    FROM information_schema.columns 
    WHERE table_name = 'global_config';
  `);

    console.log("Columns in global_config:");
    res.rows.forEach(r => {
        console.log(`${r.column_name}: ${r.data_type}`);
    });

    await client.end();
}

inspect().catch(console.error);
