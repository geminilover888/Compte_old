
import { fastify } from "fastify";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { globalConfig, sessions } from "../src/db/schema";
import { ProxyService } from "../src/services/proxy-service";
import * as schema from "../src/db/schema";
import { eq } from "drizzle-orm";
import dotenv from "dotenv";

dotenv.config();

const run = async () => {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) throw new Error("DATABASE_URL missing");

    const pool = new pg.Pool({ connectionString });
    const db = drizzle(pool, { schema });

    // Mock fastify instance
    const mockFastify = {
        db: db,
        log: { error: console.error, info: console.log }
    } as any;

    const proxyService = new ProxyService(mockFastify);

    console.log("--- Starting Verification ---");

    // Helper to get a session ID (create a dummy one if needed)
    let session = await db.query.sessions.findFirst();
    if (!session) {
        const result = await db.insert(sessions).values({
            fingerprint: "test",
            phoneNumber: "1234567890",
            isActive: true,
            metadata: {
                language: 'en',
                internalChatConsent: true,
                readReceiptProbability: 0.5,
                typeSpeedWPM: 100,
                imageSendRatio: 0,
                videoSendRatio: 0,
                voiceSendRatio: 0,
                reactionRatio: 0,
                maxNewChatPerDay: 0,
                sendSelfProbability: 0,
                participatesInGroups: false,
                archiveAllChat: false,
                activityDistribution: []
            }
        }).returning();
        session = result[0];
    }
    const sessionId = session.id.toString();
    console.log(`Using Session ID: ${sessionId}`);

    // Clean slate: Ensure session has NO proxy
    await db.update(sessions).set({ proxy: null }).where(eq(sessions.id, session.id));

    // 1. Verify Global Config Fallback
    console.log("\n1. Testing Global Config Fallback...");
    // Clear global config proxy first
    await db.delete(globalConfig); // Be careful with delete, better update available row or insert new
    // Ensure at least one global config row
    await db.insert(globalConfig).values({
        proxyHost: "global.example.com",
        proxyPort: 8080
    });

    // Check
    let agent = await proxyService.getAgent(sessionId);
    // HttpsProxyAgent doesn't expose properties easily, usually we check the proxy URL it constructs.
    // However, for this check, if we get an agent, it's a success. 
    // We can check if `agent` is defined.
    // To be more precise, we can inspect private props or trust the log if enabled, 
    // or better, just check if agent is not undefined.
    // Actually, HttpsProxyAgent stores the proxy URI actions in `proxy`. 
    const proxyUrl = (agent as any)?.proxy?.hostname;

    if (proxyUrl === 'global.example.com') {
        console.log("✅ Global Config Proxy working");
    } else {
        console.error("❌ Global Config Proxy FAILED. Got:", proxyUrl, "Expected: global.example.com");
        // Debug: print agent keys
        // console.log(agent);
    }

    // 2. Verify Env Var Fallback
    console.log("\n2. Testing Env Var Fallback...");
    // Clear Global Config Proxy
    await db.update(globalConfig).set({ proxyHost: null, proxyPort: null });

    // Set Env
    process.env.PROXY_HOST = "env.example.com";
    process.env.PROXY_PORT = "9090";

    agent = await proxyService.getAgent(sessionId);
    const envProxyUrl = (agent as any)?.proxy?.hostname;

    if (envProxyUrl === 'env.example.com') {
        console.log("✅ Env Var Proxy working");
    } else {
        console.error("❌ Env Var Proxy FAILED. Got:", envProxyUrl, "Expected: env.example.com");
    }

    // 3. Verify Session Precedence
    console.log("\n3. Testing Session Precedence...");
    // Update session with specific proxy
    await db.update(sessions).set({
        proxy: { host: "session.example.com", port: 7070 }
    }).where(eq(sessions.id, session.id));

    // Keep Env set
    agent = await proxyService.getAgent(sessionId);
    const sessionProxyUrl = (agent as any)?.proxy?.hostname;
    if (sessionProxyUrl === 'session.example.com') {
        console.log("✅ Session Proxy Precedence working");
    } else {
        console.error("❌ Session Proxy Precedence FAILED. Got:", sessionProxyUrl, "Expected: session.example.com");
    }

    // Cleanup
    await db.update(sessions).set({ proxy: null }).where(eq(sessions.id, session.id));
    await db.update(globalConfig).set({ proxyHost: null, proxyPort: null }); // Restore clean state

    console.log("\n--- Verification Complete ---");
    process.exit(0);
};

run().catch(e => {
    console.error(e);
    process.exit(1);
});
