import makeWASocket, { DisconnectReason, ConnectionState, WASocket } from "baileys";
import { FastifyInstance } from "fastify";
import { sessions, links, authentications } from "../db/schema";
import { eq, or, sql } from "drizzle-orm";
import { Boom } from "@hapi/boom";
import { usePostgresAuthState } from "./auth-service";
import { WarmingService } from "./warming-service";
import { ProxyService } from "./proxy-service";

export type Session = {
    sessionId: string;
    socket: WASocket;
    connectionState: ConnectionState;
}

export class BaileysService {
    sessions = new Map<string, Session>();
    fastify: FastifyInstance;
    warmingService: WarmingService;
    proxyService: ProxyService;

    constructor(fastify: FastifyInstance) {
        this.fastify = fastify;
        this.warmingService = new WarmingService(fastify);
        this.proxyService = new ProxyService(fastify);
    }

    async initSessions(fastify: FastifyInstance) {
        // Reset all sessions to disconnected state on startup
        await fastify.db.update(sessions).set({ isConnected: false });

        const activeSessions = await fastify.db.query.sessions.findMany({
            where: eq(sessions.isActive, true)
        });

        for (const session of activeSessions) {
            await this.startSession(session.id.toString());
        }
    }

    async createSession(phoneNumber: string) {
        // Create new session in DB
        const [newSession] = await this.fastify.db.insert(sessions).values({
            fingerprint: "chrome", // Default for now
            isActive: true, // Auto-start
            isConnected: false,
            phoneNumber: phoneNumber
        }).returning();

        const sessionId = newSession.id.toString();
        await this.startSession(sessionId);

        return newSession;
    }


    async stopSession(sessionId: string) {
        console.log(`Stopping session ${sessionId}...`);

        // 1. Mark inactive in DB
        await this.fastify.db.update(sessions)
            .set({ isActive: false, isConnected: false })
            .where(eq(sessions.id, parseInt(sessionId)));

        // 2. Close socket
        const session = this.sessions.get(sessionId);
        if (session) {
            session.socket.end(undefined);
            session.socket.ev.removeAllListeners("connection.update");
            session.socket.ev.removeAllListeners("creds.update");
            this.sessions.delete(sessionId);
        }
        console.log(`Session ${sessionId} stopped.`);
    }

    async removeSessionData(sessionId: string) {
        console.log(`Removing data for session ${sessionId}...`);

        // 1. Stop session first
        await this.stopSession(sessionId);

        const id = parseInt(sessionId);

        // 2. Delete Authentications
        await this.fastify.db.delete(authentications).where(eq(authentications.sessionId, id));

        // 3. Delete Links
        await this.fastify.db.delete(links).where(
            or(
                eq(links.sourceSessionId, id),
                eq(links.targetSessionId, id)
            )
        );

        // 4. Delete Session
        await this.fastify.db.delete(sessions).where(eq(sessions.id, id));

        console.log(`Session ${sessionId} data removed.`);
        return { success: true };
    }

    async getAllSessionStates() {
        const dbSessions = await this.fastify.db.query.sessions.findMany();
        return dbSessions.map(dbSession => {
            const memorySession = this.sessions.get(dbSession.id.toString());
            return {
                ...dbSession,
                connectionState: memorySession?.connectionState || { connection: 'close' },
            };
        });
    }

    async startSession(sessionId: string) {
        // Check if active before starting (double check)
        const dbSession = await this.fastify.db.query.sessions.findFirst({
            where: eq(sessions.id, parseInt(sessionId))
        });
        if (!dbSession?.isActive) {
            console.log(`Skipping start for inactive session ${sessionId}`);
            return;
        }

        const { state, saveCreds } = await usePostgresAuthState(this.fastify, parseInt(sessionId));

        // Get Proxy Agent
        const agent = await this.proxyService.getAgent(sessionId);

        const socket = makeWASocket({
            auth: state,
            printQRInTerminal: true,
            syncFullHistory: false,
            browser: ["Compte", "Chrome", "1.0.0"],
            agent: agent // Inject proxy agent
        });

        socket.ev.on("creds.update", saveCreds);

        socket.ev.on("connection.update", async (update: Partial<ConnectionState>) => {
            const { connection, lastDisconnect } = update;

            const session = this.sessions.get(sessionId);
            if (session) {
                session.connectionState = { ...session.connectionState, ...update };
            }

            if (connection === 'open') {
                await this.fastify.db.update(sessions)
                    .set({ isConnected: true })
                    .where(eq(sessions.id, parseInt(sessionId)));
                console.log(`Session ${sessionId} opened successfully.`);

                // Trigger warming logic
                await this.warmingService.onSessionConnected(sessionId);

            } else if (connection === 'close') {
                await this.fastify.db.update(sessions)
                    .set({ isConnected: false })
                    .where(eq(sessions.id, parseInt(sessionId)));

                const shouldReconnect = (lastDisconnect?.error as Boom)?.output?.statusCode !== DisconnectReason.loggedOut;
                console.log(`Connection closed due to ${lastDisconnect?.error}, reconnecting: ${shouldReconnect}`);

                // CRITICAL: Check if session is still active before reconnecting
                const currentDbSession = await this.fastify.db.query.sessions.findFirst({
                    where: eq(sessions.id, parseInt(sessionId))
                });

                if (shouldReconnect && currentDbSession?.isActive) {
                    this.startSession(sessionId);
                } else {
                    console.log(`Session ${sessionId} ended (Logged out or Inactive).`);
                    this.sessions.delete(sessionId);
                }
            }
        });

        // Listen for incoming messages
        socket.ev.on('messages.upsert', async ({ messages, type }) => {
            if (type !== 'notify') return;

            const incomingCount = messages.filter(m => !m.key.fromMe).length;
            if (incomingCount > 0) {
                await this.fastify.db.update(sessions)
                    .set({ totalMessagesReceived: sql`${sessions.totalMessagesReceived} + ${incomingCount}` })
                    .where(eq(sessions.id, parseInt(sessionId)));
            }
        });

        // Initial state
        this.sessions.set(sessionId, {
            sessionId,
            socket,
            connectionState: { connection: 'close' }, // Default
        });
    }

    private DEV_MODE = false; // Disabled to allow real messages

    async sendMessage(sessionId: string, to: string, text: string) {
        if (this.DEV_MODE) {
            console.log(`[DEV] Simulating send: From ${sessionId} To ${to}: "${text}"`);
            return;
        }

        const session = this.sessions.get(sessionId);
        if (!session || !session.socket) {
            throw new Error(`Session ${sessionId} not found or not connected`);
        }

        // Add jitter to delay slightly
        // await new Promise(resolve => setTimeout(resolve, Math.random() * 1000));

        // Use standard Jid format if not provided
        const jid = to.includes('@') ? to : `${to}@s.whatsapp.net`;

        await session.socket.sendMessage(jid, { text });

        // Increment sent count
        await this.fastify.db.update(sessions)
            .set({ totalMessagesSent: sql`${sessions.totalMessagesSent} + 1` })
            .where(eq(sessions.id, parseInt(sessionId)));
    }

    async sendPresenceUpdate(sessionId: string, to: string, type: 'composing' | 'paused') {
        const session = this.sessions.get(sessionId);
        if (!session || !session.socket) {
            console.warn(`[Baileys] sendPresenceUpdate: Session ${sessionId} not found`);
            return;
        }
        const jid = to.includes('@') ? to : `${to}@s.whatsapp.net`;
        console.log(`[Baileys] Sending presence '${type}' to ${jid} from session ${sessionId}`);
        await session.socket.sendPresenceUpdate(type, jid);
    }
}
