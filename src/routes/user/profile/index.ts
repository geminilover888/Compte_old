import { FastifyPluginAsync } from "fastify";
import { users } from "../../../db/schema";
import { eq } from "drizzle-orm";

const userProfileRoutes: FastifyPluginAsync = async (fastify) => {
    fastify.addHook("onRequest", fastify.authenticate);

    // GET / - Get current user profile
    fastify.get("/", async (request, reply) => {
        const user = request.user as { id: number };

        const userRecord = await fastify.db.query.users.findFirst({
            where: eq(users.id, user.id),
            columns: {
                id: true,
                username: true,
                role: true,
                metadata: true,
                createdAt: true,
            }
        });

        if (!userRecord) {
            return reply.code(404).send({ error: "User not found" });
        }

        return userRecord;
    });
};

export default userProfileRoutes;
