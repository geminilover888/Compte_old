import fp from "fastify-plugin";
import { LinkGrowthService } from "../services/link-growth-service";

declare module "fastify" {
    interface FastifyInstance {
        linkGrowth: LinkGrowthService;
    }
}

export default fp(async (fastify) => {
    const service = new LinkGrowthService(fastify);
    fastify.decorate("linkGrowth", service);

    fastify.addHook("onReady", async () => {
        // Ensure daily growth job is scheduled
        // We use a repeatable job ID so it doesn't duplicate
        await fastify.queue.add(
            "daily-growth-trigger",
            {},
            {
                repeat: {
                    pattern: "0 0 * * *", // Every day at 00:00
                },
                jobId: "daily-growth-trigger-id", // Enforce singleton
            }
        );
        fastify.log.info("[LinkGrowthPlugin] Daily growth job scheduled.");
    });
});
