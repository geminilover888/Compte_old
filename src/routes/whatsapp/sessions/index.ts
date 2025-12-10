import { FastifyPluginAsync } from "fastify";

const whatsappSessionsRoutes: FastifyPluginAsync = async (fastify) => {
    // POST / - Create and start a new session
    fastify.post<{ Body: { phoneNumber: string } }>(
        "/",
        {
            schema: {
                body: {
                    type: "object",
                    required: ["phoneNumber"],
                    properties: {
                        phoneNumber: { type: "string" },
                    },
                },
            },
        },
        async (request, reply) => {
            const { phoneNumber } = request.body;
            try {
                // This creates DB entry AND starts the socket
                const newSession = await fastify.baileys.createSession(phoneNumber);
                return newSession;
            } catch (e: any) {
                request.log.error(e);
                reply.status(500).send({ error: "Failed to create session" });
            }
        }
    );

    // POST /:id/disconnect - Disconnect a session manually
    fastify.post<{ Params: { id: string } }>("/:id/disconnect", async (request, reply) => {
        const { id } = request.params;
        try {
            await fastify.baileys.stopSession(id);
            return { success: true, message: `Session ${id} disconnected` };
        } catch (e) {
            request.log.error(e);
            reply.status(500).send({ error: "Failed to disconnect session" });
        }
    });

    // GET /status - Get detailed status of all sessions (including QR)
    fastify.get("/status", async (request, reply) => {
        try {
            return await fastify.baileys.getAllSessionStates();
        } catch (error) {
            request.log.error(error);
            reply.status(500).send({ error: "Failed to fetch session states" });
        }
    });
};

export default whatsappSessionsRoutes;
