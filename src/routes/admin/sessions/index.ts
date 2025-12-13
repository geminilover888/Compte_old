import { FastifyPluginAsync } from "fastify";
import { sessions, authentications, SessionMetadata } from "../../../db/schema";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { generateSessionConfig } from "../../../utils/session-generator";

// Validation Schemas
const CreateSessionSchema = z.object({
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

const UpdateProxySchema = z.object({
    enable: z.boolean(),
    proxy: z.object({
        host: z.string(),
        port: z.number(),
        username: z.string().optional(),
        password: z.string().optional(),
    }).optional(),
});

const UpdateSessionSchema = z.object({
    alias: z.string().optional(),
    // Allow updating specific metadata fields manually
    metadata: z.object({
        readReceiptProbability: z.number().min(0).max(1).optional(),
        typeSpeedWPM: z.number().min(1).max(300).optional(),
        imageSendRatio: z.number().min(0).max(1).optional(),
        videoSendRatio: z.number().min(0).max(1).optional(),
        voiceSendRatio: z.number().min(0).max(1).optional(),
        reactionRatio: z.number().min(0).max(1).optional(),
        willSendSelf: z.boolean().optional(),
        usePairingCode: z.boolean().optional(),
        activityDistribution: z.array(z.object({
            startTime: z.string(),
            endTime: z.string(),
            intensity: z.number()
        })).optional(),
    }).optional(),
});

const adminSessionsRoutes: FastifyPluginAsync = async (fastify) => {
    // Admin authentication hook
    fastify.addHook("onRequest", fastify.authenticateAdmin);

    // GET / - List sessions
    fastify.get("/", async (request, reply) => {
        return await fastify.db.query.sessions.findMany({
            orderBy: (sessions, { desc }) => [desc(sessions.createdAt)]
        });
    });

    // GET /status - detailed status
    fastify.get("/status", async (request, reply) => {
        return await fastify.baileys.getAllSessionStates();
    });

    // GET /:id - Detail
    fastify.get<{ Params: { id: string } }>("/:id", async (request, reply) => {
        const id = parseInt(request.params.id);
        if (isNaN(id)) return reply.code(400).send({ error: "Invalid ID" });

        const session = await fastify.db.query.sessions.findFirst({
            where: eq(sessions.id, id),
        });
        if (!session) return reply.code(404).send({ error: "Session not found" });
        return {
            ...session,
            ...fastify.baileys.getSessionState(id.toString())
        };
    });

    // POST / - Create Session
    fastify.post<{ Body: z.infer<typeof CreateSessionSchema> }>("/", async (request, reply) => {
        const result = CreateSessionSchema.safeParse(request.body);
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
                isActive: true, // Start immediately
                isConnected: false,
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
                    // If we require proxy but none set (and auto-assign disabled), we should probably fail or warn.
                    // For now, let's fail to be safe.
                    throw new Error("Proxy is required (useProxy: true) but no custom proxy provided and no Default Proxy or Environment Variables are configured.");
                }
            }

            // 4. Start Session
            await fastify.baileys.startSession(newSession.id.toString());

            return newSession;
        } catch (e) {
            request.log.error(e);
            return reply.code(500).send({ error: "Failed to create session: " + (e as Error).message });
        }
    });

    // PUT /:id/proxy - Enable/Disable Proxy
    fastify.put<{ Params: { id: string }, Body: z.infer<typeof UpdateProxySchema> }>("/:id/proxy", async (request, reply) => {
        const id = parseInt(request.params.id);
        if (isNaN(id)) return reply.code(400).send({ error: "Invalid ID" });

        const result = UpdateProxySchema.safeParse(request.body);
        if (!result.success) return reply.code(400).send(result.error);
        const { enable, proxy } = result.data;

        try {
            if (enable) {
                if (proxy) {
                    await fastify.baileys.proxyService.setProxy(id.toString(), proxy);
                }

                // Verify we have a proxy
                const agent = await fastify.baileys.proxyService.getAgent(id.toString());
                if (!agent) {
                    return reply.code(400).send({
                        error: "Proxy configuration missing. Please provide 'proxy' object, or configure a Default Proxy / Environment Variables."
                    });
                }

                const updated = await fastify.db.query.sessions.findFirst({ where: eq(sessions.id, id) });
                const message = updated?.proxy ? "Proxy enabled" : "Proxy enabled (using global environment fallback)";
                return { success: true, message, proxy: updated?.proxy };
            } else {
                // Disable proxy -> Set DB column to null
                await fastify.db.update(sessions).set({ proxy: null }).where(eq(sessions.id, id));
                return { success: true, message: "Proxy disabled (restart session to apply)" };
            }
        } catch (e) {
            return reply.code(500).send({ error: "Failed to update proxy" });
        }
    });

    // POST /:id/reset - Reset Session (Clear Auth & Restart)
    fastify.post<{ Params: { id: string } }>("/:id/reset", async (request, reply) => {
        const id = parseInt(request.params.id);
        if (isNaN(id)) return reply.code(400).send({ error: "Invalid ID" });

        try {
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

    // PUT /:id - Partial Update (Metadata)
    fastify.put<{ Params: { id: string }; Body: z.infer<typeof UpdateSessionSchema> }>("/:id", async (request, reply) => {
        const id = parseInt(request.params.id);
        if (isNaN(id)) return reply.code(400).send({ error: "Invalid ID" });

        const result = UpdateSessionSchema.safeParse(request.body);
        if (!result.success) return reply.code(400).send(result.error);

        try {
            const { metadata, alias } = result.data;

            // We need to merge metadata, not overwrite blindly
            const current = await fastify.db.query.sessions.findFirst({ where: eq(sessions.id, id) });
            if (!current) return reply.code(404).send({ error: "Session not found" });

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
            return reply.code(500).send({ error: "Update failed" });
        }
    });

    // DELETE /:id
    fastify.delete<{ Params: { id: string } }>("/:id", async (request, reply) => {
        const id = parseInt(request.params.id);
        if (isNaN(id)) return reply.code(400).send({ error: "Invalid ID" });

        try {
            await fastify.baileys.removeSessionData(id.toString());
            return { success: true, message: "Session deleted" };
        } catch (e) {
            return reply.code(500).send({ error: "Delete failed" });
        }
    });

    // Connect / Resume
    fastify.post<{ Params: { id: string } }>("/:id/connect", async (request, reply) => {
        const id = parseInt(request.params.id);
        if (isNaN(id)) return reply.code(400).send({ error: "Invalid ID" });

        try {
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

    // Disconnect (legacy/manual)
    fastify.post<{ Params: { id: string } }>("/:id/disconnect", async (request, reply) => {
        const { id } = request.params;
        try {
            await fastify.baileys.stopSession(id);
            return { success: true };
        } catch (e) {
            request.log.error(e);
            return reply.code(500).send({ error: "Failed to disconnect session" });
        }
    });

    // POST /:id/clear-stats - Clear session message statistics
    fastify.post<{ Params: { id: string } }>("/:id/clear-stats", async (request, reply) => {
        const id = parseInt(request.params.id);
        if (isNaN(id)) return reply.code(400).send({ error: "Invalid ID" });

        try {
            const [updated] = await fastify.db.update(sessions)
                .set({
                    totalMessagesSent: 0,
                    totalMessagesReceived: 0
                })
                .where(eq(sessions.id, id))
                .returning();

            if (!updated) return reply.code(404).send({ error: "Session not found" });

            return { success: true, message: "Session stats cleared", session: updated };
        } catch (e) {
            request.log.error(e);
            return reply.code(500).send({ error: "Failed to clear stats" });
        }
    });
};

export default adminSessionsRoutes;
