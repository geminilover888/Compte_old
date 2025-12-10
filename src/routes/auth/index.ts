import { FastifyPluginAsync } from "fastify";
import bcrypt from "bcryptjs";
import { users } from "../../db/schema";
import { eq } from "drizzle-orm";

const authRoutes: FastifyPluginAsync = async (fastify) => {
  // POST /auth/login
  fastify.post("/login", async (request, reply) => {
    const { username, password } = request.body as any;

    const user = await fastify.db.query.users.findFirst({
      where: eq(users.username, username),
    });

    if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
      return reply.code(401).send({ error: "Invalid credentials" });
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
};

export default authRoutes;
