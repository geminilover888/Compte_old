import { FastifyPluginAsync } from "fastify";

const queuesRoutes: FastifyPluginAsync = async (fastify) => {
    // Admin Auth
    fastify.addHook("onRequest", fastify.authenticateAdmin);

    // GET / - Queue Stats
    fastify.get("/", async (request, reply) => {
        const counts = await fastify.queue.getJobCounts(
            "wait",
            "active",
            "completed",
            "failed",
            "delayed"
        );
        const isPaused = await fastify.redis.get("queue:paused") === "true";
        return {
            queueName: "session-actions",
            isPaused,
            counts
        };
    });

    // POST /clear - Clear all queued tasks
    fastify.post("/clear", async (request, reply) => {
        await fastify.queue.drain(true); // Clear waiting and delayed
        // Optionally clean completed/failed too if "clear all" means everything
        // But usually "queued task" means pending ones.
        return { success: true, message: "Queue cleared (waiting and delayed jobs removed)" };
    });

    // POST /pause - Pause queue
    fastify.post("/pause", async (request, reply) => {
        await fastify.redis.set("queue:paused", "true");
        await fastify.queue.pause();
        return { success: true, message: "Queue paused. No new tasks will be added." };
    });

    // POST /resume - Resume queue
    fastify.post("/resume", async (request, reply) => {
        await fastify.redis.del("queue:paused");
        await fastify.queue.resume();
        return { success: true, message: "Queue resumed." };
    });

    // GET /delayed - List Delayed Jobs
    fastify.get("/delayed", async (request, reply) => {
        const jobs = await fastify.queue.getJobs(["delayed"], 0, 50, true); // limit 50
        return jobs.map(j => ({
            id: j.id,
            name: j.name,
            data: j.data,
            opts: j.opts,
            delay: j.delay,
            timestamp: j.timestamp,
            finishedOn: j.finishedOn,
            processedOn: j.processedOn,
            nextRun: j.opts.repeat ? "Repeated Job" : new Date(j.timestamp + j.delay).toISOString()
        }));
    });

    // GET /failed - List Failed Jobs
    fastify.get("/failed", async (request, reply) => {
        const jobs = await fastify.queue.getJobs(["failed"], 0, 50, true);
        return jobs.map(j => ({
            id: j.id,
            name: j.name,
            data: j.data,
            failedReason: j.failedReason,
            stacktrace: j.stacktrace,
            timestamp: j.timestamp
        }));
    });
};

export default queuesRoutes;
