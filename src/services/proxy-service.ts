import { FastifyInstance } from "fastify";
import { HttpsProxyAgent } from "https-proxy-agent";
import { sessions, globalConfig } from "../db/schema";
import { eq } from "drizzle-orm";

export class ProxyService {
    fastify: FastifyInstance;

    constructor(fastify: FastifyInstance) {
        this.fastify = fastify;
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
            const auth = username && password ? `${username}:${password}@` : '';
            const proxyUrl = `http://${auth}${host}:${port}`;
            console.log(`[Proxy] Reusing sticky proxy for session ${sessionId}: ${username || 'no-auth'}`);
            return new HttpsProxyAgent(proxyUrl);
        }

        // 2. Global Config Proxy (NEW)
        const globalSettings = await this.fastify.db.select().from(globalConfig).limit(1);
        if (globalSettings.length > 0) {
            const { proxyHost, proxyPort, proxyUsername, proxyPassword } = globalSettings[0];
            if (proxyHost && proxyPort) {
                const auth = proxyUsername && proxyPassword ? `${proxyUsername}:${proxyPassword}@` : '';
                const proxyUrl = `http://${auth}${proxyHost}:${proxyPort}`;
                // console.log(`[Proxy] Using global config proxy for session ${sessionId}`);
                return new HttpsProxyAgent(proxyUrl);
            }
        }

        // 3. Fallback to Environment Variables
        if (process.env.PROXY_HOST && process.env.PROXY_PORT) {
            const host = process.env.PROXY_HOST;
            const port = parseInt(process.env.PROXY_PORT);
            const username = process.env.PROXY_USERNAME || process.env.PROXY_USER;
            const password = process.env.PROXY_PASSWORD || process.env.PROXY_PASS;

            const auth = username && password ? `${username}:${password}@` : '';
            const proxyUrl = `http://${auth}${host}:${port}`;
            // console.log(`[Proxy] Using global env proxy for session ${sessionId}`);
            // console.log(`[Proxy] Using global env proxy for session ${sessionId}`);
            return new HttpsProxyAgent(proxyUrl);
        }

        // 4. BrightData Environment Variables
        const bdCustomer = process.env.BRIGHTDATA_CUSTOMER_ID;
        const bdZone = process.env.BRIGHTDATA_ZONE;
        const bdSecret = process.env.BRIGHTDATA_SECRET_KEY;

        if (bdCustomer && bdZone && bdSecret) {
            const host = "brd.superproxy.io";
            const port = 22225;
            const username = `brd-customer-${bdCustomer}-zone-${bdZone}`;
            const password = bdSecret;

            const auth = `${username}:${password}@`;
            const proxyUrl = `http://${auth}${host}:${port}`;
            // console.log(`[Proxy] Using BrightData env proxy for session ${sessionId}`);
            return new HttpsProxyAgent(proxyUrl);
        }

        return undefined;
    }

    async setProxy(sessionId: string, proxy: { host: string; port: number; username?: string; password?: string }) {
        const id = parseInt(sessionId);
        await this.fastify.db.update(sessions)
            .set({ proxy })
            .where(eq(sessions.id, id));
    }
}
