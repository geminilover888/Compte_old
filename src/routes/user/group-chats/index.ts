import { FastifyPluginAsync } from "fastify";
import { groupChats, sessions, users } from "../../../db/schema";
import { eq, and } from "drizzle-orm";

const userGroupChatsRoutes: FastifyPluginAsync = async (fastify) => {
    fastify.addHook("onRequest", fastify.authenticate);

    // GET / - List group chats (joined vs not joined)
    fastify.get<{ Querystring: { sessionId: string } }>("/", async (request, reply) => {
        const { sessionId } = request.query;
        if (!sessionId) return reply.code(400).send({ error: "sessionId is required" });

        const session = await fastify.db.query.sessions.findFirst({
            where: eq(sessions.id, parseInt(sessionId))
        });

        if (!session) return reply.code(404).send({ error: "Session not found" });

        // Ensure user owns this session?
        // const user = request.user as { id: number };
        // if (session.ownerId !== user.id) return reply.code(403).send({ error: "Not your session" });

        // 1. Get all DB Groups
        const dbGroups = await fastify.db.query.groupChats.findMany();

        // 2. Get Joined Groups from Baileys
        let joinedGroupJids: string[] = [];
        try {
            const joinedGroupsDict = await fastify.baileys.getJoinedGroups(sessionId);
            joinedGroupJids = Object.keys(joinedGroupsDict);
        } catch (e) {
            request.log.warn("Failed to fetch joined groups from Baileys, using empty list");
        }

        const joined: typeof groupChats.$inferSelect[] = [];
        const notJoined: typeof groupChats.$inferSelect[] = [];

        // Admin session for meta fetching
        const adminSession = await fastify.db.query.sessions.findFirst({
            where: and(eq(sessions.isActive, true), eq(sessions.isConnected, true), eq(sessions.isOwned, true))
        });

        // Optional optimization: fetch all Baileys groups from admin once?
        // But Baileys doesn't have "global fetch all groups" unless admin is caught up.
        // We will fetch on demand or skip count if unavailable.

        for (const g of dbGroups) {
            if (!g.groupChatId) continue;

            const isJoined = joinedGroupJids.includes(g.groupChatId);
            let participantCount = 0;

            if (isJoined) {
                // Fetch fresh metadata from current session
                try {
                    const meta = await fastify.baileys.getGroupMetadata(sessionId, g.groupChatId);
                    participantCount = meta.participants.length;
                } catch (e) { }
            } else if (adminSession) {
                // Fetch via admin
                try {
                    const meta = await fastify.baileys.getGroupMetadata(adminSession.id.toString(), g.groupChatId);
                    participantCount = meta.participants.length;
                } catch (e) { }
            }

            const payload = { ...g, totalParticipants: participantCount };

            if (isJoined) joined.push(payload);
            else notJoined.push(payload);
        }

        return { joined, notJoined };
    });

    // POST /:id/join - Join Logic
    fastify.post<{ Params: { id: string }, Body: { sessionId: string } }>(
        "/:id/join",
        async (request, reply) => {
            const groupId = parseInt(request.params.id);
            const { sessionId } = request.body; // Expect string or number? Body usually auto-parsed.

            // Validate Group
            const group = await fastify.db.query.groupChats.findFirst({
                where: eq(groupChats.id, groupId)
            });
            if (!group || !group.groupChatId) return reply.code(404).send({ error: "Group not found" });

            // Validate User Session
            const session = await fastify.db.query.sessions.findFirst({
                where: eq(sessions.id, parseInt(sessionId))
            });
            if (!session) return reply.code(404).send({ error: "Session not found" });

            // Validate User Max Join Limit
            const user = request.user as { id: number };
            const userRecord = await fastify.db.query.users.findFirst({
                where: eq(users.id, user.id)
            });

            const maxJoin = userRecord?.metadata?.maxGroupJoin ?? Infinity;

            // Check current joined count
            let joinedCount = 0;
            try {
                const joinedDict = await fastify.baileys.getJoinedGroups(sessionId);
                joinedCount = Object.keys(joinedDict).length;
            } catch (e) {
                return reply.code(503).send({ error: "Failed to check session state (Baileys)" });
            }

            if (joinedCount >= maxJoin) {
                return reply.code(403).send({ error: `Max group join limit reached (${maxJoin})` });
            }

            // Check Group Target Limit (Fetch current count)
            const adminSession = await fastify.db.query.sessions.findFirst({
                where: and(eq(sessions.isActive, true), eq(sessions.isConnected, true), eq(sessions.isOwned, true))
            });

            if (!adminSession) return reply.code(503).send({ error: "System busy (No admin session)" });

            let currentGroupCount = 0;
            try {
                const meta = await fastify.baileys.getGroupMetadata(adminSession.id.toString(), group.groupChatId);
                currentGroupCount = meta.participants.length;
            } catch (e) {
                return reply.code(404).send({ error: "Group not found on WhatsApp" });
            }

            if (group.metadata?.targetNumberOfUser && currentGroupCount >= group.metadata.targetNumberOfUser) {
                return reply.code(403).send({ error: "Group is full" });
            }

            // 50/50 Logic
            const isSelfJoin = Math.random() >= 0.5;
            let method = "";

            try {
                if (isSelfJoin) {
                    method = "invite";
                    const code = await fastify.baileys.getGroupInviteCode(adminSession.id.toString(), group.groupChatId);
                    if (!code) throw new Error("Failed to get invite code from WhatsApp");
                    await fastify.baileys.groupAcceptInvite(sessionId, code);
                } else {
                    method = "add";
                    const phone = session.phoneNumber;
                    if (!phone) throw new Error("Session has no phone number");
                    await fastify.baileys.groupParticipantsUpdate(
                        adminSession.id.toString(),
                        group.groupChatId,
                        [phone],
                        "add"
                    );
                }

                // Check "isOwned" Promotion
                let promoted = false;
                // Check if user is "isOwned user" (session is owned)
                if (session.isOwned) {
                    if (Math.random() >= 0.5) {
                        try {
                            if (session.phoneNumber) {
                                await fastify.baileys.groupParticipantsUpdate(
                                    adminSession.id.toString(),
                                    group.groupChatId,
                                    [session.phoneNumber],
                                    "promote"
                                );
                            }
                            promoted = true;
                        } catch (e) {
                            request.log.warn("Failed to promote user: " + e);
                        }
                    }
                }

                return { success: true, method, promoted };

            } catch (err) {
                request.log.error(err);
                return reply.code(500).send({ error: "Failed to join group", details: (err as Error).message });
            }
        });
};

export default userGroupChatsRoutes;
