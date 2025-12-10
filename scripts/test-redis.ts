import "dotenv/config";
import Fastify from "fastify";
import redisPlugin from "../src/plugins/redis";

async function main() {
    console.log("Starting Redis Worker Test...");
    const fastify = Fastify();
    await fastify.register(redisPlugin);

    // We need to verify that the worker defined in plugins/redis.ts is actually running.
    // The worker handles "warmingMessage" by calling fastify.baileys.warmingService.processWarmingMessage
    // But in this script, fastify.baileys is NOT registered (unless we register baileys plugin, which we avoid for simple test).

    // WAIT. If the worker code tries to access `fastify.baileys`, it will CRASH if the plugin isn't present or mocked.
    // In `d:\SideProject\compte\src\plugins\redis.ts`:
    // } else if (job.name === "warmingMessage") {
    //    await fastify.baileys.warmingService.processWarmingMessage(linkId);
    // }

    // So we MUST mock fastify.baileys to verify the worker call.

    const mockWarmingService = {
        processWarmingMessage: async (linkId: number) => {
            console.log(`[TEST] Worker called processWarmingMessage for link ${linkId}`);
        }
    };

    fastify.decorate("baileys", {
        warmingService: mockWarmingService
    });

    await fastify.ready();

    console.log("Adding test job to queue...");
    await fastify.queue.add("warmingMessage", { linkId: 12345 }, { delay: 100 });

    console.log("Job added. Waiting for worker execution...");
    await new Promise(resolve => setTimeout(resolve, 5000));

    process.exit(0);
}

main().catch(console.error);
