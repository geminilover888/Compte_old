
import { FastifyPluginAsync } from "fastify";
import { sessions, authentications, SessionMetadata } from "../../../db/schema";
import { eq, and } from "drizzle-orm";
import { z } from "zod";
import { generateSessionConfig } from "../../../utils/session-generator";

// Validation Schemas
const CreateUserSessionSchema = z.object({
    phoneNumber: z.string().min(10).optional(),
    useProxy: z.boolean().default(true),
    usePairingCode: z.boolean().default(false),
    proxy: z.object({
        host: z.string(),
        port: z.number(),
        username: z.string().optional(),
        password: z.string().optional(),
    }).optional(),
    alias: z.string().optional(),
});

const UpdateUserSessionSchema = z.object({
    alias: z.string().optional(),
    metadata: z.object({
        readReceiptProbability: z.number().min(0).max(1).optional(),
        typeSpeedWPM: z.number().min(1).max(300).optional(),
        imageSendRatio: z.number().min(0).max(1).optional(),
        videoSendRatio: z.number().min(0).max(1).optional(),
        voiceSendRatio: z.number().min(0).max(1).optional(),
        reactionRatio: z.number().min(0).max(1).optional(),
        willSendSelf: z.boolean().optional(),
        archiveAllChat: z.boolean().optional(),
        usePairingCode: z.boolean().optional(),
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

        const dbSessions = await fastify.db.query.sessions.findMany({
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

        return dbSessions.map(session => ({
            ...session,
            ...fastify.baileys.getSessionState(session.id.toString())
        }));
    });

    // POST / - Create User Session
    fastify.post<{ Body: z.infer<typeof CreateUserSessionSchema> }>("/", async (request, reply) => {
        const user = request.user as { id: number };
        const result = CreateUserSessionSchema.safeParse(request.body);
        if (!result.success) return reply.code(400).send(result.error);

        const { phoneNumber, useProxy, usePairingCode } = result.data;

        try {
            // 1. Generate Config
            const metadata = generateSessionConfig(useProxy);
            metadata.usePairingCode = usePairingCode;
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
                alias: result.data.alias,
            }).returning();

            // 3. Handle Proxy
            if (useProxy) {
                if (result.data.proxy) {
                    await fastify.baileys.proxyService.setProxy(newSession.id.toString(), result.data.proxy);
                }

                // Ensure proxy is actually set if useProxy is true
                const agent = await fastify.baileys.proxyService.getAgent(newSession.id.toString());
                if (!agent && useProxy) {
                    throw new Error("Proxy is required (useProxy: true) but no custom proxy provided and no Default Proxy or Environment Variables are configured.");
                }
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

        return {
            ...session,
            ...fastify.baileys.getSessionState(session.id.toString())
        };
    });

    // PUT /:id - Configure Session
    fastify.put<{ Params: { id: string }; Body: z.infer<typeof UpdateUserSessionSchema> }>("/:id", async (request, reply) => {
        const user = request.user as { id: number };
        const id = parseInt(request.params.id);
        if (isNaN(id)) return reply.code(400).send({ error: "Invalid ID" });

        const result = UpdateUserSessionSchema.safeParse(request.body);
        if (!result.success) return reply.code(400).send(result.error);
        const { metadata, alias } = result.data;

        try {
            // Verify OWNERSHIP
            const current = await fastify.db.query.sessions.findFirst({
                where: and(
                    eq(sessions.id, id),
                    eq(sessions.ownerId, user.id)
                )
            });

            if (!current) return reply.code(404).send({ error: "Session not found or not owned" });

            const updates: any = {};
            if (metadata) {
                const currentMeta = current.metadata as SessionMetadata || {};
                updates.metadata = { ...currentMeta, ...metadata };
            }
            if (alias !== undefined) {
                updates.alias = alias;
            }

            if (Object.keys(updates).length === 0) {
                return current;
            }

            const [updated] = await fastify.db.update(sessions)
                .set(updates)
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
            return reply.code(500).send({ error: "Delete failed: " + (e as Error).message });
        }
    });

    // POST /:id/connect - Connect/Resume Session
    fastify.post<{ Params: { id: string } }>("/:id/connect", async (request, reply) => {
        const user = request.user as { id: number };
        const id = parseInt(request.params.id);
        if (isNaN(id)) return reply.code(400).send({ error: "Invalid ID" });

        try {
            // Verify OWNERSHIP
            const current = await fastify.db.query.sessions.findFirst({
                where: and(
                    eq(sessions.id, id),
                    eq(sessions.ownerId, user.id)
                )
            });

            if (!current) return reply.code(404).send({ error: "Session not found or not owned" });

            // 1. Mark active in DB
            await fastify.db.update(sessions)
                .set({ isActive: true })
                .where(eq(sessions.id, id));

            // 2. Start
            await fastify.baileys.startSession(id.toString());
            return { success: true, message: "Session started" };
        } catch (e) {
            request.log.error(e);
            return reply.code(500).send({ error: "Failed to start session" });
        }
    });

    // POST /:id/disconnect - Disconnect Session
    fastify.post<{ Params: { id: string } }>("/:id/disconnect", async (request, reply) => {
        const user = request.user as { id: number };
        const id = parseInt(request.params.id);
        if (isNaN(id)) return reply.code(400).send({ error: "Invalid ID" });

        try {
            // Verify OWNERSHIP
            const current = await fastify.db.query.sessions.findFirst({
                where: and(
                    eq(sessions.id, id),
                    eq(sessions.ownerId, user.id)
                )
            });

            if (!current) return reply.code(404).send({ error: "Session not found or not owned" });

            await fastify.baileys.stopSession(id.toString());
            return { success: true };
        } catch (e) {
            request.log.error(e);
            return reply.code(500).send({ error: "Failed to disconnect session" });
        }
    });

    // POST /:id/reset - Reset Session (Clear Auth & Restart)
    fastify.post<{ Params: { id: string } }>("/:id/reset", async (request, reply) => {
        const user = request.user as { id: number };
        const id = parseInt(request.params.id);
        if (isNaN(id)) return reply.code(400).send({ error: "Invalid ID" });

        try {
            // Verify OWNERSHIP
            const current = await fastify.db.query.sessions.findFirst({
                where: and(
                    eq(sessions.id, id),
                    eq(sessions.ownerId, user.id)
                )
            });

            if (!current) return reply.code(404).send({ error: "Session not found or not owned" });

            // 1. Stop
            await fastify.baileys.stopSession(id.toString());

            // 2. Clear Auth Data (DB)
            await fastify.db.delete(authentications).where(eq(authentications.sessionId, id));

            // 3. Re-activate & Restart
            await fastify.db.update(sessions)
                .set({ isActive: true })
                .where(eq(sessions.id, id));

            await fastify.baileys.startSession(id.toString());

            return { success: true, message: "Session reset successfully" };
        } catch (e) {
            request.log.error(e);
            return reply.code(500).send({ error: "Failed to reset session" });
        }
    });
};

export default userSessionsRoutes;
