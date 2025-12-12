
import { FastifyPluginAsync } from "fastify";
import { sessions, SessionMetadata } from "../../../db/schema";
import { eq, and } from "drizzle-orm";
import { z } from "zod";
import { generateSessionConfig } from "../../../utils/session-generator";

// Validation Schemas
const CreateUserSessionSchema = z.object({
    phoneNumber: z.string().min(10),
    useProxy: z.boolean().default(true),
});

const UpdateUserSessionSchema = z.object({
    metadata: z.object({
        readReceiptProbability: z.number().min(0).max(1).optional(),
        typeSpeedWPM: z.number().min(1).max(300).optional(),
        imageSendRatio: z.number().min(0).max(1).optional(),
        videoSendRatio: z.number().min(0).max(1).optional(),
        voiceSendRatio: z.number().min(0).max(1).optional(),
        reactionRatio: z.number().min(0).max(1).optional(),
        willSendSelf: z.boolean().optional(),
        archiveAllChat: z.boolean().optional(),
        activityDistribution: z.array(z.object({
            startTime: z.string(),
            endTime: z.string(),
            intensity: z.number()
        })).optional(),
    }).optional(),
});

const userSessionsRoutes: FastifyPluginAsync = async (fastify) => {

    // Auth Hook
    fastify.addHook("onRequest", async (request, reply) => {
        try {
            await request.jwtVerify();
        } catch (err) {
            reply.send(err);
        }
    });

    // GET / - List My Sessions
    fastify.get("/", async (request, reply) => {
        const user = request.user as { id: number };

        return await fastify.db.query.sessions.findMany({
            where: and(
                eq(sessions.ownerId, user.id),
                // We assume user can only see their own sessions.
                // Should we enforce isOwned = false? 
                // schema default is true. If we force false on create, then checking ownerId is enough.
                // But explicit check is safer if logic changes.
                // Actually, user might own a session that became 'system'? Unlikely.
                // Just checking ownerId is standard.
                eq(sessions.ownerId, user.id)
            ),
            orderBy: (sessions, { desc }) => [desc(sessions.createdAt)]
        });
    });

    // POST / - Create User Session
    fastify.post<{ Body: z.infer<typeof CreateUserSessionSchema> }>("/", async (request, reply) => {
        const user = request.user as { id: number };
        const result = CreateUserSessionSchema.safeParse(request.body);
        if (!result.success) return reply.code(400).send(result.error);

        const { phoneNumber, useProxy } = result.data;

        try {
            // 1. Generate Config
            const metadata = generateSessionConfig(useProxy);
            const fingerprint = ["chrome", "firefox", "edge"][Math.floor(Math.random() * 3)];

            // 2. Insert DB
            const [newSession] = await fastify.db.insert(sessions).values({
                phoneNumber,
                fingerprint,
                isActive: true,
                isConnected: false,
                isOwned: false, // Critical: User sessions are NOT system owned
                ownerId: user.id, // Assign owner
                metadata: metadata as SessionMetadata,
            }).returning();

            // 3. Handle Proxy
            if (useProxy) {
                await fastify.baileys.proxyService.getAgent(newSession.id.toString());
            }

            // 4. Start Session
            await fastify.baileys.startSession(newSession.id.toString());

            // 5. Initialize Link Growth
            await fastify.linkGrowth.initializeSessionLinks(newSession.id);

            // 6. Schedule Group Creation (if new user joined)
            // "When new non isOwned user joined... create a group"
            if (!newSession.isOwned) {
                await fastify.groupManagement.scheduleGroupCreation(newSession.id);
            }

            return newSession;
        } catch (e) {
            request.log.error(e);
            return reply.code(500).send({ error: "Failed to create session: " + (e as Error).message });
        }
    });

    // GET /:id - Get User Session
    fastify.get<{ Params: { id: string } }>("/:id", async (request, reply) => {
        const user = request.user as { id: number };
        const id = parseInt(request.params.id);
        if (isNaN(id)) return reply.code(400).send({ error: "Invalid ID" });

        const session = await fastify.db.query.sessions.findFirst({
            where: and(
                eq(sessions.id, id),
                eq(sessions.ownerId, user.id)
            )
        });

        if (!session) return reply.code(404).send({ error: "Session not found" });

        return session;
    });

    // PUT /:id - Configure Session
    fastify.put<{ Params: { id: string }; Body: z.infer<typeof UpdateUserSessionSchema> }>("/:id", async (request, reply) => {
        const user = request.user as { id: number };
        const id = parseInt(request.params.id);
        if (isNaN(id)) return reply.code(400).send({ error: "Invalid ID" });

        const result = UpdateUserSessionSchema.safeParse(request.body);
        if (!result.success) return reply.code(400).send(result.error);
        const { metadata } = result.data;

        try {
            // Verify OWNERSHIP
            const current = await fastify.db.query.sessions.findFirst({
                where: and(
                    eq(sessions.id, id),
                    eq(sessions.ownerId, user.id)
                )
            });

            if (!current) return reply.code(404).send({ error: "Session not found or not owned" });

            const currentMeta = current.metadata as SessionMetadata || {};
            const newMeta = { ...currentMeta, ...metadata };

            const [updated] = await fastify.db.update(sessions)
                .set({ metadata: newMeta })
                .where(eq(sessions.id, id))
                .returning();

            return updated;
        } catch (e) {
            request.log.error(e);
            return reply.code(500).send({ error: "Update failed" });
        }
    });

    // DELETE /:id - Delete User Session
    fastify.delete<{ Params: { id: string } }>("/:id", async (request, reply) => {
        const user = request.user as { id: number };
        const id = parseInt(request.params.id);
        if (isNaN(id)) return reply.code(400).send({ error: "Invalid ID" });

        try {
            // Verify OWNERSHIP before deletion
            const current = await fastify.db.query.sessions.findFirst({
                where: and(
                    eq(sessions.id, id),
                    eq(sessions.ownerId, user.id)
                )
            });

            if (!current) return reply.code(404).send({ error: "Session not found or not owned" });

            // Use the same cleanup method as admin route
            await fastify.baileys.removeSessionData(id.toString());

            return { success: true, message: "Session deleted" };
        } catch (e) {
            request.log.error(e);
            return reply.code(500).send({ error: "Delete failed" });
        }
    });
};

export default userSessionsRoutes;
