import * as dotenv from "dotenv";
dotenv.config();

// Disable Baileys initialization for this script to avoid conflict errors
process.env.DISABLE_BAILEYS_INIT = 'true';

import Fastify from "fastify";
import app from "../src/app";

async function main() {
    // Suppress logs
    const originalLog = console.log;
    const originalError = console.error;
    console.log = () => { };
    console.error = () => { };

    const server = Fastify({ logger: false });
    // We need to pass options/plugins? app is the plugin.
    await server.register(app);
    await server.ready();

    // Restore logs
    console.log = originalLog;
    console.error = originalError;

    console.log(server.printRoutes());
    process.exit(0);
}
main();
