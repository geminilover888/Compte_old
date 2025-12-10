import fp from "fastify-plugin";
import fastifyJwt from "@fastify/jwt";
import { FastifyReply, FastifyRequest } from "fastify";
import { users } from "../db/schema"; // Adjust path to your schema
import { eq } from "drizzle-orm";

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
          if (process.env.API_SECRET && apiKey === process.env.API_SECRET) {
            request.user = {
              id: 0,
              username: "admin",
              role: "admin",
            };
            return;
          }

          const user = await fastify.db.query.users.findFirst({
            where: eq(users.apiKey, apiKey),
          });

          if (!user) {
            return reply.code(401).send({ error: "Invalid API Key" });
          }

          request.user = {
            id: user.id,
            username: user.username,
            role: user.role,
          };
          return;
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
    authenticate: any;
    authenticateAdmin: any;
  }
}
