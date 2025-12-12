import { FastifyPluginAsync } from "fastify";
import bcrypt from "bcryptjs";
import { users } from "../../db/schema";
import { eq } from "drizzle-orm";

const authRoutes: FastifyPluginAsync = async (fastify) => {
  // POST /auth/login
  fastify.post("/login", async (request, reply) => {
    const { username, password } = request.body as { username: string; password: string };

    const user = await fastify.db.query.users.findFirst({
      where: eq(users.username, username),
    });

    if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
      return reply.code(401).send({ error: "Invalid credentials" });
    }

    if (user.role === 'admin') {
      return reply.code(403).send({ error: "Admins must use API Key" });
    }

    const token = fastify.jwt.sign({
      id: user.id,
      username: user.username,
      role: user.role,
    });

    return {
      status: "success",
      token: token,
      user: { id: user.id, username: user.username, role: user.role },
    };
  });

  // GET /auth/test-api-key
  fastify.get(
    "/test-api-key",
    {
      onRequest: [fastify.authenticate],
    },
    async (request, reply) => {
      const apiKey = request.headers["x-api-key"];

      // Since fastify.authenticate allows JWT too, we must strictly check for API key here
      if (!apiKey) {
        return reply.code(401).send({ error: "API Key required" });
      }

      // If we got here, fastify.authenticate has already validated the key or token.
      // But we double check that an API key was actually used to authenticate.
      // Note: fastify.authenticate sets request.user.
      // If the user authenticated via JWT, apiKey header might be missing or ignored by the plugin if JWT was present & preferred?
      // Looking at the auth plugin:
      // It checks `x-api-key` first. If string, it validates it.
      // If NOT string, it proceeds to `jwtVerify()`.
      // So if `x-api-key` header is present, the plugin uses it. start
      // But if I pass BOTH, and `x-api-key` is invalid, the plugin returns 401 (line 35).
      // If I pass BOTH, and `x-api-key` is VALID, it sets user and returns.
      // The only case to guard against is if `x-api-key` is MISSING, and the user provided a valid JWT.
      // In that case `authenticate` succeeds via JWT.
      // So checking `if (!apiKey)` is sufficient to ensure they provided the header.
      // And since the plugin prioritizes the header, we know it was used for auth if present.

      return {
        status: "success",
        message: "API Key is valid",
        user: request.user,
      };
    }
  );
};

export default authRoutes;
