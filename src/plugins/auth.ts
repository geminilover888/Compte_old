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
        const apiKey = request.headers["x-api-key"];

        if (typeof apiKey === "string") {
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
    },
  );
});

declare module "fastify" {
  interface FastifyInstance {
    authenticate: any;
  }
}
