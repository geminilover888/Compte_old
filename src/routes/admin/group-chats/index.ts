import { FastifyPluginAsync } from "fastify";
import { groupChats, sessions } from "../../../db/schema";
import { eq, and, inArray } from "drizzle-orm"; // Added inArray

const groupChatsRoutes: FastifyPluginAsync = async (fastify) => {
    fastify.addHook("onRequest", fastify.authenticateAdmin);

    fastify.get("/", async (request, reply) => {
        return await fastify.db.query.groupChats.findMany();
    });

    // POST / - Create group chat
    fastify.post<{ Body: { subject: string; participants?: number[]; targetNumberOfUser: number } }>(
        "/",
        async (request, reply) => {
            const { subject, participants = [], targetNumberOfUser } = request.body;

            // 1. Find an active admin session (isOwned=true, isConnected=true)
            const adminSession = await fastify.db.query.sessions.findFirst({
                where: and(
                    eq(sessions.isActive, true),
                    eq(sessions.isConnected, true),
                    eq(sessions.isOwned, true)
                )
            });

            if (!adminSession) {
                return reply.code(503).send({ error: "No active admin session available to create group" });
            }

            try {
                // 1.5 Resolve participant Session IDs to Phone Numbers (JIDs)
                let participantPhoneNumbers: string[] = [];
                if (participants.length > 0) {
                    const participantSessions = await fastify.db.query.sessions.findMany({
                        where: inArray(sessions.id, participants),
                        columns: {
                            phoneNumber: true,
                        }
                    });

                    // Filter out sessions without phone numbers
                    participantPhoneNumbers = participantSessions
                        .map(s => s.phoneNumber)
                        .filter((p): p is string => !!p);
                }

                // 2. Create group on WhatsApp
                const groupData = await fastify.baileys.createGroup(
                    adminSession.id.toString(),
                    subject,
                    participantPhoneNumbers
                );

                // 3. Store in DB
                const [newGroup] = await fastify.db.insert(groupChats).values({
                    groupChatId: groupData.id,
                    subject,
                    ownerId: adminSession.ownerId,
                    metadata: { targetNumberOfUser }
                }).returning();

                return newGroup;
            } catch (err) {
                request.log.error(err);
                return reply.code(500).send({ error: "Failed to create group on WhatsApp", details: (err as Error).message });
            }
        }
    );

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
