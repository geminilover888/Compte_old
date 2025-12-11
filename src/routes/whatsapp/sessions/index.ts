import { FastifyPluginAsync } from "fastify";
import { sessions, authentications } from "../../../db/schema";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { generateSessionConfig } from "../../../utils/session-generator";

// Validation Schemas
const CreateSessionSchema = z.object({
    phoneNumber: z.string().min(10),
    useProxy: z.boolean().default(true),
});

const UpdateProxySchema = z.object({
    enable: z.boolean(),
});

const UpdateSessionSchema = z.object({
    // Allow updating specific metadata fields manually
    metadata: z.object({
        readReceiptProbability: z.number().min(0).max(1).optional(),
        typeSpeedWPM: z.number().min(1).max(300).optional(),
        imageSendRatio: z.number().min(0).max(1).optional(),
        videoSendRatio: z.number().min(0).max(1).optional(),
        voiceSendRatio: z.number().min(0).max(1).optional(),
        reactionRatio: z.number().min(0).max(1).optional(),
        willSendSelf: z.boolean().optional(),
        activityDistribution: z.array(z.any()).optional(), // Loose validation for now
    }).optional(),
});

const whatsappSessionsRoutes: FastifyPluginAsync = async (fastify) => {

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
        return session;
    });

    // POST / - Create Session
    fastify.post<{ Body: z.infer<typeof CreateSessionSchema> }>("/", async (request, reply) => {
        const result = CreateSessionSchema.safeParse(request.body);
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
                isActive: true, // Start immediately
                isConnected: false,
                metadata: metadata as any,
            }).returning();

            // 3. Handle Proxy
            if (useProxy) {
                // Ensure proxy is generated (getAgent generates if missing)
                await fastify.baileys.proxyService.getAgent(newSession.id.toString());
            }

            // 4. Start Session
            await fastify.baileys.startSession(newSession.id.toString());

            return newSession;
        } catch (e: any) {
            request.log.error(e);
            return reply.code(500).send({ error: "Failed to create session: " + e.message });
        }
    });

    // PUT /:id/proxy - Enable/Disable Proxy
    fastify.put<{ Params: { id: string }, Body: z.infer<typeof UpdateProxySchema> }>("/:id/proxy", async (request, reply) => {
        const id = parseInt(request.params.id);
        if (isNaN(id)) return reply.code(400).send({ error: "Invalid ID" });

        const result = UpdateProxySchema.safeParse(request.body);
        if (!result.success) return reply.code(400).send(result.error);
        const { enable } = result.data;

        try {
            if (enable) {
                await fastify.baileys.proxyService.getAgent(id.toString()); // Generate if missing

                const updated = await fastify.db.query.sessions.findFirst({ where: eq(sessions.id, id) });
                return { success: true, message: "Proxy enabled", proxy: updated?.proxy };
            } else {
                // Disable proxy -> Set DB column to null
                await fastify.db.update(sessions).set({ proxy: null }).where(eq(sessions.id, id));
                return { success: true, message: "Proxy disabled (restart session to apply)" };
            }
        } catch (e: any) {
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

            // 3. Restart
            await fastify.baileys.startSession(id.toString());

            return { success: true, message: "Session reset successfully" };
        } catch (e: any) {
            request.log.error(e);
            return reply.code(500).send({ error: "Failed to reset session" });
        }
    });

    // PUT /:id - Partial Update (Metadata)
    fastify.put<{ Params: { id: string }; Body: any }>("/:id", async (request, reply) => {
        const id = parseInt(request.params.id);
        if (isNaN(id)) return reply.code(400).send({ error: "Invalid ID" });

        const result = UpdateSessionSchema.safeParse(request.body);
        if (!result.success) return reply.code(400).send(result.error);

        const { metadata } = result.data;

        try {
            // We need to merge metadata, not overwrite blindly
            const current = await fastify.db.query.sessions.findFirst({ where: eq(sessions.id, id) });
            if (!current) return reply.code(404).send({ error: "Session not found" });

            const currentMeta = current.metadata as any || {};
            const newMeta = { ...currentMeta, ...metadata };

            const [updated] = await fastify.db.update(sessions)
                .set({ metadata: newMeta })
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
};

export default whatsappSessionsRoutes;

