import { FastifyPluginAsync } from "fastify";
import { links, sessions, SessionMetadata } from "../../../db/schema";
import { eq } from "drizzle-orm";
import { enrichLink } from "../../../services/link-serializer";


const linksRoutes: FastifyPluginAsync = async (fastify) => {
    fastify.addHook("onRequest", fastify.authenticateAdmin);

    // Helper to load messages - Logc moved to services/link-serializer.ts


    // GET / - List links
    fastify.get("/", async (request, reply) => {
        const result = await fastify.db.query.links.findMany({
            with: {
                sourceSession: true,
                targetSession: true,
                targetGroup: true
            }
        });
        return result.map(enrichLink);
    });

    // GET /:id - Get link by ID
    fastify.get<{ Params: { id: string } }>("/:id", async (request, reply) => {
        const id = parseInt(request.params.id);
        if (isNaN(id)) return reply.code(400).send({ error: "Invalid ID" });

        const link = await fastify.db.query.links.findFirst({
            where: eq(links.id, id),
            with: {
                sourceSession: true,
                targetSession: true,
                targetGroup: true
            }
        });

        if (!link) return reply.code(404).send({ error: "Link not found" });
        return enrichLink(link);
    });

    // POST / - Create link
    fastify.post<{ Body: typeof links.$inferInsert }>("/", async (request, reply) => {
        try {
            const newLink = await fastify.db.insert(links).values(request.body).returning();

            // Enrich response
            const link = await fastify.db.query.links.findFirst({
                where: eq(links.id, newLink[0].id),
                with: {
                    sourceSession: true,
                    targetSession: true,
                    targetGroup: true
                }
            });
            if (!link) return newLink[0];
            return enrichLink(link);
        } catch (e) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            if ((e as any).code === '23503') { // Foreign key violation
                return reply.code(400).send({ error: "Invalid reference (session or group chat)" });
            }
            throw e;
        }
    });

    // PUT /:id - Update link
    fastify.put<{ Params: { id: string }; Body: Partial<typeof links.$inferInsert> }>(
        "/:id",
        async (request, reply) => {
            const id = parseInt(request.params.id);
            if (isNaN(id)) return reply.code(400).send({ error: "Invalid ID" });

            const updatedLink = await fastify.db
                .update(links)
                .set(request.body)
                .where(eq(links.id, id))
                .returning();

            if (updatedLink.length === 0) {
                return reply.code(404).send({ error: "Link not found" });
            }

            // Enrich response
            const link = await fastify.db.query.links.findFirst({
                where: eq(links.id, updatedLink[0].id),
                with: {
                    sourceSession: true,
                    targetSession: true,
                    targetGroup: true
                }
            });
            if (!link) return updatedLink[0];
            return enrichLink(link);
        }
    );

    // DELETE /:id - Delete link
    fastify.delete<{ Params: { id: string } }>("/:id", async (request, reply) => {
        const id = parseInt(request.params.id);
        if (isNaN(id)) return reply.code(400).send({ error: "Invalid ID" });

        const deletedLink = await fastify.db
            .delete(links)
            .where(eq(links.id, id))
            .returning();

        if (deletedLink.length === 0) {
            return reply.code(404).send({ error: "Link not found" });
        }
        return deletedLink[0];
    });
};

export default linksRoutes;
