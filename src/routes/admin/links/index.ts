import { FastifyPluginAsync } from "fastify";
import { links, sessions, SessionMetadata } from "../../../db/schema";
import { eq } from "drizzle-orm";
import * as fs from 'fs';
import * as path from 'path';

const linksRoutes: FastifyPluginAsync = async (fastify) => {
    fastify.addHook("onRequest", fastify.authenticateAdmin);

    // Helper to load messages
    let messagesCache: { en: { message: string }[]; cn: { message: string }[] } | null = null;
    const getMessages = () => {
        if (messagesCache) return messagesCache;

        const load = (filename: string) => {
            try {
                const filePath = path.join(process.cwd(), 'src', 'data', 'messages', filename);
                const content = fs.readFileSync(filePath, 'utf-8');
                return JSON.parse(content);
            } catch (e) {
                console.error(`Failed to load messages from ${filename}`, e);
                return [{ message: "Hello!" }];
            }
        };

        messagesCache = {
            en: load('messages.json'),
            cn: load('messages_cn.json')
        };
        return messagesCache;
    };

    const enrichLink = (link: typeof links.$inferSelect & { sourceSession: typeof sessions.$inferSelect | null }) => {
        const meta = link.sourceSession?.metadata as SessionMetadata;
        const lang = meta?.language === 'cn' ? 'cn' : 'en';
        const msgs = getMessages()[lang];

        const config = (link.config || {}) as { nextMessageIndex?: number };
        const nextIndex = config.nextMessageIndex || 0;

        const message = msgs.length > 0
            ? msgs[nextIndex % msgs.length].message
            : "Hello!";

        const { sourceSession, ...rest } = link;

        return {
            ...rest,
            config: {
                ...config,
                nextMessageContent: message
            }
        };
    };

    // GET / - List links
    fastify.get("/", async (request, reply) => {
        const result = await fastify.db.query.links.findMany({
            with: { sourceSession: true }
        });
        return result.map(enrichLink);
    });

    // GET /:id - Get link by ID
    fastify.get<{ Params: { id: string } }>("/:id", async (request, reply) => {
        const id = parseInt(request.params.id);
        if (isNaN(id)) return reply.code(400).send({ error: "Invalid ID" });

        const link = await fastify.db.query.links.findFirst({
            where: eq(links.id, id),
            with: { sourceSession: true }
        });

        if (!link) return reply.code(404).send({ error: "Link not found" });
        return enrichLink(link);
    });

    // POST / - Create link
    fastify.post<{ Body: typeof links.$inferInsert }>("/", async (request, reply) => {
        try {
            const newLink = await fastify.db.insert(links).values(request.body).returning();

            // Enrich response
            const link = await fastify.db.query.links.findFirst({
                where: eq(links.id, newLink[0].id),
                with: { sourceSession: true }
            });
            if (!link) return newLink[0];
            return enrichLink(link);
        } catch (e) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            if ((e as any).code === '23503') { // Foreign key violation
                return reply.code(400).send({ error: "Invalid reference (session or group chat)" });
            }
            throw e;
        }
    });

    // PUT /:id - Update link
    fastify.put<{ Params: { id: string }; Body: Partial<typeof links.$inferInsert> }>(
        "/:id",
        async (request, reply) => {
            const id = parseInt(request.params.id);
            if (isNaN(id)) return reply.code(400).send({ error: "Invalid ID" });

            const updatedLink = await fastify.db
                .update(links)
                .set(request.body)
                .where(eq(links.id, id))
                .returning();

            if (updatedLink.length === 0) {
                return reply.code(404).send({ error: "Link not found" });
            }

            // Enrich response
            const link = await fastify.db.query.links.findFirst({
                where: eq(links.id, updatedLink[0].id),
                with: { sourceSession: true }
            });
            if (!link) return updatedLink[0];
            return enrichLink(link);
        }
    );

    // DELETE /:id - Delete link
    fastify.delete<{ Params: { id: string } }>("/:id", async (request, reply) => {
        const id = parseInt(request.params.id);
        if (isNaN(id)) return reply.code(400).send({ error: "Invalid ID" });

        const deletedLink = await fastify.db
            .delete(links)
            .where(eq(links.id, id))
            .returning();

        if (deletedLink.length === 0) {
            return reply.code(404).send({ error: "Link not found" });
        }
        return deletedLink[0];
    });
};

export default linksRoutes;
