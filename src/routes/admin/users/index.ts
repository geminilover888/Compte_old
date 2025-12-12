import { FastifyPluginAsync } from "fastify";
import { users } from "../../../db/schema";
import { eq } from "drizzle-orm";
import bcrypt from "bcryptjs";

const userRoutes: FastifyPluginAsync = async (fastify) => {
    fastify.addHook("onRequest", fastify.authenticateAdmin);

    // GET / - List users
    fastify.get("/", async (request, reply) => {
        return await fastify.db.query.users.findMany();
    });

    // GET /:id - Get user by ID
    fastify.get<{ Params: { id: string } }>("/:id", async (request, reply) => {
        const id = parseInt(request.params.id);
        if (isNaN(id)) return reply.code(400).send({ error: "Invalid ID" });

        const user = await fastify.db.query.users.findFirst({
            where: eq(users.id, id),
        });

        if (!user) return reply.code(404).send({ error: "User not found" });
        return user;
    });

    // POST / - Create user
    fastify.post<{ Body: typeof users.$inferInsert }>("/", async (request, reply) => {
        const userData = request.body;

        // Hash password if provided
        if (userData.passwordHash) {
            userData.passwordHash = await bcrypt.hash(userData.passwordHash, 10);
        } else {
            return reply.code(400).send({ error: "Password is required" });
        }

        // Default metadata
        if (!userData.metadata) {
            userData.metadata = { maxGroupJoin: 3 };
        } else if (typeof userData.metadata.maxGroupJoin === 'undefined') {
            userData.metadata.maxGroupJoin = 3;
        }

        try {
            const newUser = await fastify.db.insert(users).values(userData).returning();
            return newUser[0];
        } catch (e) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            if ((e as any).code === '23505') { // Unique constraint violation
                return reply.code(409).send({ error: "Username or API Key already exists" });
            }
            throw e;
        }
    });

    // PUT /:id - Update user
    fastify.put<{ Params: { id: string }; Body: Partial<typeof users.$inferInsert> }>(
        "/:id",
        async (request, reply) => {
            const id = parseInt(request.params.id);
            if (isNaN(id)) return reply.code(400).send({ error: "Invalid ID" });

            const updates = request.body;

            if (updates.passwordHash) {
                updates.passwordHash = await bcrypt.hash(updates.passwordHash, 10);
            }

            const updatedUser = await fastify.db
                .update(users)
                .set({ ...updates })
                .where(eq(users.id, id))
                .returning();

            if (updatedUser.length === 0) {
                return reply.code(404).send({ error: "User not found" });
            }
            return updatedUser[0];
        }
    );

    // DELETE /:id - Delete user
    fastify.delete<{ Params: { id: string } }>("/:id", async (request, reply) => {
        const id = parseInt(request.params.id);
        if (isNaN(id)) return reply.code(400).send({ error: "Invalid ID" });

        const deletedUser = await fastify.db
            .delete(users)
            .where(eq(users.id, id))
            .returning();

        if (deletedUser.length === 0) {
            return reply.code(404).send({ error: "User not found" });
        }
        return deletedUser[0];
    });
};

export default userRoutes;
