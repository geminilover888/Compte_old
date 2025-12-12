import fp from "fastify-plugin";
import fastifyJwt from "@fastify/jwt";
import { FastifyReply, FastifyRequest } from "fastify";

export default fp(async (fastify) => {
  fastify.register(fastifyJwt, {
    secret: process.env.JWT_SECRET || "supersecret123",
  });

  fastify.decorate(
    "authenticate",
    async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        if (request.method === 'OPTIONS') return;
        const apiKey = request.headers["x-api-key"];

        if (typeof apiKey === "string") {
          // Master API Key for development/admin access
          // We use the same default as previously used in seed to ensure dev environment works
          const VALID_SECRET = process.env.API_SECRET || "default_dev_secret";

          if (apiKey === VALID_SECRET) {
            request.user = {
              id: 0,
              username: "admin",
              role: "admin",
            };
            return;
          }

          // If an API key is provided but valid secret didn't match, fail immediately
          // We no longer support per-user API keys
          return reply.code(401).send({ error: "Invalid API Key" });
        }

        await request.jwtVerify();
      } catch (err) {
        console.error(err);
        reply.code(401).send({
          error: "Unauthorized",
          message: "Missing or invalid token/key",
        });
      }
    }
  );

  fastify.decorate(
    "authenticateAdmin",
    async (request: FastifyRequest, reply: FastifyReply) => {
      await fastify.authenticate(request, reply);
      if (reply.sent) return;

      const user = request.user as { role: string } | undefined;
      if (user?.role !== "admin") {
        return reply.code(403).send({ error: "Forbidden: Admin access required" });
      }
    }
  );
});

declare module "fastify" {
  interface FastifyInstance {
    authenticate: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
    authenticateAdmin: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
}
