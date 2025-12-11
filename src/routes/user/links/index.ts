import { FastifyPluginAsync } from "fastify";
import { links } from "../../../db/schema";
import { eq } from "drizzle-orm";

const userLinksRoutes: FastifyPluginAsync = async (fastify) => {
    // Auth Hook - Require JWT authentication
    fastify.addHook("onRequest", async (request, reply) => {
        try {
            await request.jwtVerify();
        } catch (err) {
            reply.send(err);
        }
    });

    // GET / - List My Links
    fastify.get("/", async (request, reply) => {
        const user = request.user as { id: number };

        // Find all links where the source session is owned by the authenticated user
        const userLinks = await fastify.db.query.links.findMany({
            with: {
                sourceSession: true,
                targetSession: true,
                targetGroup: true,
            },
        });

        // Filter links to only include those where sourceSession is owned by user
        const filteredLinks = userLinks.filter(
            (link) => link.sourceSession?.ownerId === user.id
        );

        return filteredLinks;
    });

    // GET /:id - Get Link by ID
    fastify.get<{ Params: { id: string } }>("/:id", async (request, reply) => {
        const user = request.user as { id: number };
        const id = parseInt(request.params.id);

        if (isNaN(id)) {
            return reply.code(400).send({ error: "Invalid ID" });
        }

        // Find the link with all related data
        const link = await fastify.db.query.links.findFirst({
            where: eq(links.id, id),
            with: {
                sourceSession: true,
                targetSession: true,
                targetGroup: true,
            },
        });

        if (!link) {
            return reply.code(404).send({ error: "Link not found" });
        }

        // Verify ownership - user must own the source session
        if (link.sourceSession?.ownerId !== user.id) {
            return reply.code(404).send({ error: "Link not found" });
        }

        return link;
    });
};

export default userLinksRoutes;
