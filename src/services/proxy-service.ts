import { FastifyInstance } from "fastify";
import { HttpsProxyAgent } from "https-proxy-agent";
import { sessions } from "../db/schema";
import { eq } from "drizzle-orm";
import { randomBytes } from "crypto";

export class ProxyService {
    fastify: FastifyInstance;

    constructor(fastify: FastifyInstance) {
        this.fastify = fastify;
    }

    private generateRandomSessionId(): string {
        return randomBytes(8).toString('hex');
    }

    async getAgent(sessionId: string): Promise<HttpsProxyAgent<string> | undefined> {
        const id = parseInt(sessionId);
        const session = await this.fastify.db.query.sessions.findFirst({
            where: eq(sessions.id, id)
        });

        if (!session) return undefined;

        // 1. Use existing proxy if available
        if (session.proxy) {
            const { host, port, username, password } = session.proxy;
            const proxyUrl = `http://${username}:${password}@${host}:${port}`;
            console.log(`[Proxy] Reusing sticky proxy for session ${sessionId}: ${username}`);
            return new HttpsProxyAgent(proxyUrl);
        }

        // 2. Generate new sticky proxy (BrightData)
        const customerId = process.env.BRIGHTDATA_CUSTOMER_ID;
        const zone = process.env.BRIGHTDATA_ZONE;
        const secret = process.env.BRIGHTDATA_SECRET_KEY;

        if (!customerId || !zone || !secret) {
            console.warn(`[Proxy] BrightData credentials missing (BRIGHTDATA_CUSTOMER_ID, BRIGHTDATA_ZONE, BRIGHTDATA_SECRET_KEY). Skipping proxy for session ${sessionId}.`);
            return undefined;
        }

        const proxySessionId = this.generateRandomSessionId();
        const username = `brd-customer-${customerId}-zone-${zone}-country-my-session-${proxySessionId}`;
        const host = 'brd.superproxy.io';
        const port = 22225;

        // Save to DB
        const proxyConfig = {
            host,
            port,
            username,
            password: secret
        };

        await this.fastify.db.update(sessions)
            .set({ proxy: proxyConfig })
            .where(eq(sessions.id, id));

        console.log(`[Proxy] Assigned new sticky proxy to session ${sessionId}: ${username}`);

        const proxyUrl = `http://${username}:${secret}@${host}:${port}`;
        return new HttpsProxyAgent(proxyUrl);
    }
}
