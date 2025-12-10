import { FastifyPluginAsync } from "fastify";
import { groupChats } from "../../../db/schema";
import { eq } from "drizzle-orm";

const groupChatsRoutes: FastifyPluginAsync = async (fastify) => {
    fastify.addHook("onRequest", fastify.authenticateAdmin);

    // GET / - List group chats
    fastify.get("/", async (request, reply) => {
        return await fastify.db.query.groupChats.findMany();
    });

    // GET /:id - Get group chat by ID
    fastify.get<{ Params: { id: string } }>("/:id", async (request, reply) => {
        const id = parseInt(request.params.id);
        if (isNaN(id)) return reply.code(400).send({ error: "Invalid ID" });

        const groupChat = await fastify.db.query.groupChats.findFirst({
            where: eq(groupChats.id, id),
        });

        if (!groupChat) return reply.code(404).send({ error: "Group chat not found" });
        return groupChat;
    });

    // POST / - Create group chat
    fastify.post<{ Body: typeof groupChats.$inferInsert }>("/", async (request, reply) => {
        const newGroupChat = await fastify.db.insert(groupChats).values(request.body).returning();
        return newGroupChat[0];
    });

    // PUT /:id - Update group chat
    fastify.put<{ Params: { id: string }; Body: Partial<typeof groupChats.$inferInsert> }>(
        "/:id",
        async (request, reply) => {
            const id = parseInt(request.params.id);
            if (isNaN(id)) return reply.code(400).send({ error: "Invalid ID" });

            const updatedGroupChat = await fastify.db
                .update(groupChats)
                .set(request.body)
                .where(eq(groupChats.id, id))
                .returning();

            if (updatedGroupChat.length === 0) {
                return reply.code(404).send({ error: "Group chat not found" });
            }
            return updatedGroupChat[0];
        }
    );

    // DELETE /:id - Delete group chat
    fastify.delete<{ Params: { id: string } }>("/:id", async (request, reply) => {
        const id = parseInt(request.params.id);
        if (isNaN(id)) return reply.code(400).send({ error: "Invalid ID" });

        const deletedGroupChat = await fastify.db
            .delete(groupChats)
            .where(eq(groupChats.id, id))
            .returning();

        if (deletedGroupChat.length === 0) {
            return reply.code(404).send({ error: "Group chat not found" });
        }
        return deletedGroupChat[0];
    });
};

export default groupChatsRoutes;
