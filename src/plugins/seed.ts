import fp from "fastify-plugin";
import { globalConfig, users } from "../db/schema";
import { eq } from "drizzle-orm";
import bcrypt from "bcryptjs";

export default fp(async (fastify) => {
    try {
        const config = await fastify.db.query.globalConfig.findFirst();

        if (!config) {
            await fastify.db.insert(globalConfig).values({
                minMessageInterval: 1000,
                maxMessageInterval: 5000,
                maxMessagesPerTurn: 3,
                maxConsecutiveMessageCount: 5,
                maxGroupMembers: 50,
                scalingFactor: 1.0,
            });
            fastify.log.info("Seeded global config");
        }

        const adminUser = await fastify.db.query.users.findFirst({
            where: eq(users.username, "admin"),
        });

        if (!adminUser) {
            const passwordHash = await bcrypt.hash("admin123", 10);
            await fastify.db.insert(users).values({
                username: "admin",
                passwordHash,
                apiKey: process.env.API_SECRET || "default_dev_secret",
                role: "admin",
            });
            fastify.log.info("Seeded admin user");
        }
    } catch (err) {
        fastify.log.error(err, "Failed to seed data");
    }
});
