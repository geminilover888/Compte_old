import fp from "fastify-plugin";
import { Queue, Worker } from "bullmq";
import IORedis from "ioredis";

export default fp(async (fastify) => {
  const connection = new IORedis(process.env.REDIS_URL!, {
    maxRetriesPerRequest: null,
  });

  const sessionQueue = new Queue("session-actions", { connection });

  const worker = new Worker(
    "session-actions",
    async (job) => {
      if (job.name === "sendMessage") {
        const { sessionId } = job.data;
        fastify.log.info(
          `[Worker] Simulating typing for Session ${sessionId}...`,
        );
      } else if (job.name === "warmingMessage") {
        const { linkId } = job.data;
        await fastify.baileys.warmingService.processWarmingMessage(linkId);
      } else if (job.name === "daily-growth-trigger") {
        await fastify.linkGrowth.scheduleDailyGrowth();
      } else if (job.name === "create-link") {
        const { sessionId } = job.data;
        await fastify.linkGrowth.executeScheduledLinkCreation(sessionId);
      }
    },
    { connection },
  );

  fastify.decorate("redis", connection);
  fastify.decorate("queue", sessionQueue);

  fastify.addHook("onClose", async () => {
    await worker.close();
    await sessionQueue.close();
  });
});

declare module "fastify" {
  interface FastifyInstance {
    queue: Queue;
    redis: IORedis;
  }
}
