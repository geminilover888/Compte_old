import { FastifyPluginAsync } from "fastify";
import { globalConfig } from "../../../db/schema";

/**
 * User-accessible endpoint for fetching global configuration.
 * This endpoint exposes only public configuration fields,
 * excluding sensitive data like proxy credentials.
 */
const userConfigRoutes: FastifyPluginAsync = async (fastify) => {
    fastify.addHook("onRequest", fastify.authenticate);

    /**
     * GET /
     * Returns the public global configuration fields.
     * Excludes: proxy credentials, internal IDs.
     */
    fastify.get("/", async (request, reply) => {
        const config = await fastify.db.query.globalConfig.findFirst();
        if (!config) {
            return reply.code(404).send({ error: "Global config not found" });
        }

        // Return only public global config fields
        const publicConfig = {
            minMessageInterval: config.minMessageInterval,
            maxMessageInterval: config.maxMessageInterval,
            maxConsecutiveMessageCount: config.maxConsecutiveMessageCount,
            maxGroupMembers: config.maxGroupMembers,
            scalingFactor: config.scalingFactor,
            scalingCeiling: config.scalingCeiling,
            scalingCeilingIncrement: config.scalingCeilingIncrement,
            initialSessionLinks: config.initialSessionLinks,
            maxLinksPerUser: config.maxLinksPerUser,
            isGroupServiceRunning: config.isGroupServiceRunning,
            updatedAt: config.updatedAt,
        };

        return publicConfig;
    });
};

export default userConfigRoutes;
