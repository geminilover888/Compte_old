import { FastifyPluginAsync } from "fastify";
import { sessions } from "../../../db/schema";
import { eq } from "drizzle-orm";

const sessionsRoutes: FastifyPluginAsync = async (fastify) => {
    fastify.addHook("onRequest", fastify.authenticateAdmin);

    // GET / - List sessions
    fastify.get("/", async (request, reply) => {
        return await fastify.db.query.sessions.findMany();
    });

    // GET /:id - Get session by ID
    fastify.get<{ Params: { id: string } }>("/:id", async (request, reply) => {
        const id = parseInt(request.params.id);
        if (isNaN(id)) return reply.code(400).send({ error: "Invalid ID" });

        const session = await fastify.db.query.sessions.findFirst({
            where: eq(sessions.id, id),
        });

        if (!session) return reply.code(404).send({ error: "Session not found" });
        return session;
    });

    // POST / - Create session
    fastify.post<{ Body: typeof sessions.$inferInsert }>("/", async (request, reply) => {
        try {
            const newSession = await fastify.db.insert(sessions).values(request.body).returning();
            return newSession[0];
        } catch (e: any) {
            // Handle constraints if any, e.g. phone number uniqueness
            if (e.code === '23505') {
                return reply.code(409).send({ error: "Phone number already exists" });
            }
            throw e;
        }
    });

    // PUT /:id - Update session
    fastify.put<{ Params: { id: string }; Body: Partial<typeof sessions.$inferInsert> }>(
        "/:id",
        async (request, reply) => {
            const id = parseInt(request.params.id);
            if (isNaN(id)) return reply.code(400).send({ error: "Invalid ID" });

            const updatedSession = await fastify.db
                .update(sessions)
                .set(request.body)
                .where(eq(sessions.id, id))
                .returning();

            if (updatedSession.length === 0) {
                return reply.code(404).send({ error: "Session not found" });
            }
            return updatedSession[0];
        }
    );

    // DELETE /:id - Delete session
    fastify.delete<{ Params: { id: string } }>("/:id", async (request, reply) => {
        const id = parseInt(request.params.id);
        if (isNaN(id)) return reply.code(400).send({ error: "Invalid ID" });

        // Use service to cleanup everything
        try {
            await fastify.baileys.removeSessionData(id.toString());
            return { success: true, message: "Session and related data deleted" };
        } catch (e) {
            request.log.error(e);
            return reply.code(500).send({ error: "Failed to delete session" });
        }
    });
};

export default sessionsRoutes;
