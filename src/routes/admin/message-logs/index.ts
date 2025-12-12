import { FastifyPluginAsync } from "fastify";
import { messageLogs } from "../../../db/schema";
import { eq } from "drizzle-orm";

const messageLogsRoutes: FastifyPluginAsync = async (fastify) => {
    // Admin authentication hook
    fastify.addHook("onRequest", fastify.authenticateAdmin);

    // GET / - List all message logs
    fastify.get<{ Querystring: { linkId?: string } }>("/", async (request, reply) => {
        const { linkId } = request.query;

        if (linkId) {
            const id = parseInt(linkId);
            if (isNaN(id)) return reply.code(400).send({ error: "Invalid linkId" });

            return await fastify.db.query.messageLogs.findMany({
                where: eq(messageLogs.linkId, id),
                with: {
                    link: {
                        with: {
                            sourceSession: true,
                            targetSession: true,
                        }
                    }
                },
                orderBy: (messageLogs, { desc }) => [desc(messageLogs.createdAt)]
            });
        }

        return await fastify.db.query.messageLogs.findMany({
            with: {
                link: {
                    with: {
                        sourceSession: true,
                        targetSession: true,
                    }
                }
            },
            orderBy: (messageLogs, { desc }) => [desc(messageLogs.createdAt)]
        });
    });

    // GET /:id - Retrieve a single message log
    fastify.get<{ Params: { id: string } }>("/:id", async (request, reply) => {
        const id = parseInt(request.params.id);
        if (isNaN(id)) return reply.code(400).send({ error: "Invalid ID" });

        const log = await fastify.db.query.messageLogs.findFirst({
            where: eq(messageLogs.id, id),
            with: {
                link: {
                    with: {
                        sourceSession: true,
                        targetSession: true,
                    }
                }
            }
        });

        if (!log) return reply.code(404).send({ error: "Message log not found" });
        return log;
    });

    // DELETE / - Clear all message logs
    fastify.delete("/", async (request, reply) => {
        await fastify.db.delete(messageLogs);
        return { success: true, message: "All message logs cleared" };
    });
};

export default messageLogsRoutes;
