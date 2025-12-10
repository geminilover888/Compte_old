import { FastifyPluginAsync } from "fastify";
import { globalConfig } from "../../../db/schema";
import { eq } from "drizzle-orm";

const configRoutes: FastifyPluginAsync = async (fastify) => {
    fastify.addHook("onRequest", fastify.authenticateAdmin);

    fastify.get("/", async (request, reply) => {
        const config = await fastify.db.query.globalConfig.findFirst();
        if (!config) {
            // Should have been seeded, but handle anyway
            return reply.code(404).send({ error: "Global config not found" });
        }
        return config;
    });

    fastify.put("/", async (request, reply) => {
        const config = await fastify.db.query.globalConfig.findFirst();
        if (!config) {
            return reply.code(404).send({ error: "Global config not found" });
        }

        // Allow updating partial fields.
        // In a real app we'd want Zod validation here.
        const updates = request.body as Partial<typeof globalConfig.$inferInsert>;

        // We only have one row, so we update it.
        // Using returning() to get back the updated row.
        const updated = await fastify.db
            .update(globalConfig)
            .set({
                ...updates,
                updatedAt: new Date(),
            })
            .where(eq(globalConfig.id, config.id))
            .returning();

        return updated[0];
    });
};

export default configRoutes;
