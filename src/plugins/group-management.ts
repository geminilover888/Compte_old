import fp from "fastify-plugin";
import { GroupManagementService } from "../services/group-management-service";

export default fp(async (fastify) => {
    const service = new GroupManagementService(fastify);
    fastify.decorate("groupManagement", service);

    fastify.addHook("onReady", async () => {
        // Schedule nightly group update
        await fastify.queue.add(
            "nightly-group-update",
            {},
            {
                repeat: {
                    pattern: "0 0 * * *", // Every day at 00:00
                },
                jobId: "nightly-group-update-id",
            }
        );
        fastify.log.info("[GroupMgmt] Nightly update job scheduled.");
    });
});

declare module "fastify" {
    interface FastifyInstance {
        groupManagement: GroupManagementService;
    }
}
