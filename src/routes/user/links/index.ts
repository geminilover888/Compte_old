import { FastifyPluginAsync } from "fastify";
import { links } from "../../../db/schema";
import { enrichLink } from "../../../services/link-serializer";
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

        // Filter links to only include those where sourceSession or targetSession is owned by user
        const filteredLinks = userLinks.filter(
            (link) => link.sourceSession?.ownerId === user.id || link.targetSession?.ownerId === user.id
        );

        return filteredLinks.map(enrichLink);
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

        // Verify ownership - user must own the source session OR the target session
        const isOwnerSource = link.sourceSession?.ownerId === user.id;
        const isOwnerTarget = link.targetSession?.ownerId === user.id;

        if (!isOwnerSource && !isOwnerTarget) {
            return reply.code(404).send({ error: "Link not found" });
        }

        return enrichLink(link);
    });
};

export default userLinksRoutes;
