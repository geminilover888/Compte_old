import makeWASocket, { DisconnectReason, ConnectionState, WASocket, AnyMessageContent } from "baileys";
import { FastifyInstance } from "fastify";
import { sessions, links, authentications, messageLogs, SessionMetadata } from "../db/schema";
import { eq, or, sql, and, inArray, ne } from "drizzle-orm";
import { Boom } from "@hapi/boom";
import { usePostgresAuthState } from "./auth-service";
import { WarmingService } from "./warming-service";
import { ProxyService } from "./proxy-service";

export type Session = {
    sessionId: string;
    socket: WASocket;
    connectionState: ConnectionState;
    pairingCode?: string;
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

    getSessionSocket(sessionId: string): WASocket | undefined {
        return this.sessions.get(sessionId)?.socket;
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

        // 2a. Delete Message Logs (depend on Links)
        // Find links that will be deleted
        const sessionLinks = await this.fastify.db.query.links.findMany({
            where: or(
                eq(links.sourceSessionId, id),
                eq(links.targetSessionId, id)
            ),
            columns: { id: true }
        });

        if (sessionLinks.length > 0) {
            const linkIds = sessionLinks.map(l => l.id);
            await this.fastify.db.delete(messageLogs).where(
                inArray(messageLogs.linkId, linkIds)
            );
        }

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
                pairingCode: memorySession?.pairingCode,
            };
        });
    }

    getSessionState(sessionId: string) {
        const memorySession = this.sessions.get(sessionId);
        return {
            connectionState: memorySession?.connectionState || { connection: 'close' },
            pairingCode: memorySession?.pairingCode,
        };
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

        const meta = dbSession.metadata as SessionMetadata;
        const usePairingCode = meta?.usePairingCode && !state.creds.registered;

        const socket = makeWASocket({
            auth: state,
            printQRInTerminal: !usePairingCode, // Disable QR print if using pairing code
            syncFullHistory: false,
            browser: ["Compte", "Chrome", "1.0.0"],
            agent: agent, // Inject proxy agent
            connectTimeoutMs: 60000,
            defaultQueryTimeoutMs: 60000,
        });

        // Initial state - Register BEFORE listeners to capture early events
        this.sessions.set(sessionId, {
            sessionId,
            socket,
            connectionState: { connection: 'close' }, // Default
        });

        if (usePairingCode && dbSession.phoneNumber) {
            // Request pairing code
            setTimeout(async () => {
                if (!state.creds.registered) {
                    try {
                        const p = dbSession.phoneNumber!.replace(/[^0-9]/g, '');
                        const code = await socket.requestPairingCode(p);
                        console.log(`[Baileys] Pairing Code for ${sessionId}: ${code}`);
                        const session = this.sessions.get(sessionId);
                        if (session) {
                            session.pairingCode = code;
                        }
                    } catch (e) {
                        console.error(`[Baileys] Failed to request pairing code for ${sessionId}:`, e);
                    }
                }
            }, 3000); // Wait a bit for socket init
        }

        socket.ev.on("creds.update", saveCreds);

        socket.ev.on("connection.update", async (update: Partial<ConnectionState>) => {
            const { connection, lastDisconnect, qr } = update;
            console.log(`[Baileys] Session ${sessionId} update: ${connection || 'no-state'} (QR: ${!!qr})`);

            const session = this.sessions.get(sessionId);
            if (session) {
                session.connectionState = { ...session.connectionState, ...update };
            }

            if (connection === 'open') {
                // Update Phone Number if missing
                if (state.creds.me) {
                    const myJid = state.creds.me.id;
                    const myPhone = myJid.split(':')[0]; // JID format: 1234567890:99@s.whatsapp.net or 1234567890@s.whatsapp.net
                    const currentSessionId = parseInt(sessionId);

                    // [NEW] Check for Duplicates
                    // Check if any OTHER session has this phone number
                    const duplicateSession = await this.fastify.db.query.sessions.findFirst({
                        where: and(
                            eq(sessions.phoneNumber, myPhone),
                            ne(sessions.id, currentSessionId)
                        )
                    });

                    if (duplicateSession) {
                        console.warn(`[Baileys] DUPLICATE DETECTED! Session ${sessionId} tried to login with ${myPhone}, but session ${duplicateSession.id} already has it. Resetting...`);

                        // 1. Close Socket immediately
                        try {
                            // Force close with logout reason might trigger auto-logout on phone? 
                            // Or just end it.
                            session?.socket?.end(undefined);
                        } catch (e) {
                            console.error(`[Baileys] Error closing duplicate socket:`, e);
                        }

                        // 2. Stop Session logic (update DB to inactive)
                        await this.stopSession(sessionId);

                        // 3. Clear Auth Data so it asks for QR again
                        await this.fastify.db.delete(authentications).where(eq(authentications.sessionId, currentSessionId));

                        // 4. Restart to show new QR
                        // We need to re-activate it first because stopSession sets isActive=false
                        await this.fastify.db.update(sessions)
                            .set({ isActive: true })
                            .where(eq(sessions.id, currentSessionId));

                        // Start again
                        this.startSession(sessionId);

                        return; // EXIT HERE so we don't mark as connected or save phone
                    }

                    try {
                        await this.fastify.db.update(sessions)
                            .set({
                                isConnected: true,
                                phoneNumber: myPhone
                            })
                            .where(eq(sessions.id, currentSessionId));
                    } catch (e) {
                        console.error(`[Baileys] Failed to update phone number for session ${sessionId}:`, e);
                    }
                } else {
                    await this.fastify.db.update(sessions)
                        .set({ isConnected: true })
                        .where(eq(sessions.id, parseInt(sessionId)));
                }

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

                // Handle Reaction Logic
                const currentSession = await this.fastify.db.query.sessions.findFirst({
                    where: eq(sessions.id, parseInt(sessionId))
                });

                const meta = currentSession?.metadata as SessionMetadata;
                const ratio = meta?.reactionRatio || 0; // 0-1, e.g. 0.5 

                const readReceiptProb = meta?.readReceiptProbability || 0;

                for (const msg of messages) {
                    if (msg.key.fromMe) continue;

                    const senderJid = msg.key.remoteJid;
                    if (!senderJid) continue;

                    const senderPhone = senderJid.split('@')[0];

                    // Check if sender is an active session in our DB (Warming Peer)
                    const senderSession = await this.fastify.db.query.sessions.findFirst({
                        where: and(
                            eq(sessions.phoneNumber, senderPhone),
                            eq(sessions.isActive, true)
                        )
                    });

                    if (!senderSession) continue;

                    // 0. Update Warming Link State (if exists)
                    // We need to find the link where Source = ME (sessionId) and Target = SENDER (senderSession.id)
                    // To tell the WarmingService that "Other" has replied.
                    const myWarmingLink = await this.fastify.db.query.links.findFirst({
                        where: and(
                            eq(links.sourceSessionId, parseInt(sessionId)),
                            eq(links.targetSessionId, senderSession.id)
                        )
                    });

                    if (myWarmingLink) {
                        // Update lastMessageFrom = 'other' AND hasReceivedMessage = true
                        const currentConfig = myWarmingLink.config as any; // Cast to access custom props
                        await this.fastify.db.update(links)
                            .set({
                                config: {
                                    ...currentConfig,
                                    lastMessageFrom: 'other',
                                    hasReceivedMessage: true //! [NEW] Flag that we received a message
                                }
                            })
                            .where(eq(links.id, myWarmingLink.id));
                        // console.log(`[Baileys] Updated link ${myWarmingLink.id} state to lastMessageFrom='other'`);
                    } else {
                        // [NEW] If no link exists, create one!
                        // This ensures that if a user messages us first (which they should!), we track it.
                        // And we set hasReceivedMessage = true so we can reply later.

                        // We need global config for defaults... or just minimal defaults.
                        const nextScheduled = new Date(Date.now() + 5000).toISOString(); // Schedule a potential reply?

                        await this.fastify.db.insert(links).values({
                            sourceSessionId: parseInt(sessionId),
                            targetSessionId: senderSession.id,
                            linkType: "dm",
                            config: {
                                interactionStrength: 1.0,
                                nextInteractionScheduled: nextScheduled,
                                nextMessageIndex: 0,
                                messagesRemainingInTurn: 0,
                                hasReceivedMessage: true // [NEW] crucial
                            }
                        });
                        console.log(`[Baileys] Created REVERSE link for collected message: ${sessionId} -> ${senderSession.id}`);
                    }

                    // 1. Reaction Logic
                    if (Math.random() < ratio) {
                        const emojis = ['❤️', '👍', '🤣', '😂', '😊'];
                        const reactionEmoji = emojis[Math.floor(Math.random() * emojis.length)];
                        // Add delay (2-8s)
                        const reactionDelay = 2000 + Math.random() * 6000;

                        setTimeout(async () => {
                            try {
                                console.log(`[Baileys] Session ${sessionId} reacting with ${reactionEmoji} to ${msg.key.remoteJid}`);
                                await socket.sendMessage(msg.key.remoteJid!, {
                                    react: { text: reactionEmoji, key: msg.key }
                                });
                            } catch (e) {
                                console.error(`[Baileys] Failed to react:`, e);
                            }
                        }, reactionDelay);
                    }

                    // 2. Read Receipt Logic
                    if (Math.random() < readReceiptProb) {
                        // Delay read receipt slightly (1-5s) to mimic human
                        const readDelay = 1000 + Math.random() * 4000;
                        setTimeout(async () => {
                            try {
                                // Mark as read
                                await socket.readMessages([msg.key]);
                                // console.log(`[Baileys] Session ${sessionId} sent read receipt to ${msg.key.remoteJid}`);
                            } catch (e) {
                                console.error(`[Baileys] Failed to send read receipt:`, e);
                            }
                        }, readDelay);
                    }
                }
            }

            // 3. Auto-Archive Check (for INCOMING messages to the User Session)
            // If this session has archiveAllChat = true, we archive the chat
            const sessionForArchive = await this.fastify.db.query.sessions.findFirst({
                where: eq(sessions.id, parseInt(sessionId))
            });
            const metaForArchive = sessionForArchive?.metadata as SessionMetadata;

            if (metaForArchive?.archiveAllChat) {
                // We archive the chat of the sender
                // Get all unique chats from messages
                const uniqueChats = new Set(messages.map(m => m.key.remoteJid));
                for (const chatJid of uniqueChats) {
                    if (chatJid) {
                        // Delay slightly to ensure "read" or other processing happens first? 
                        // Baileys doc says chatModify works fine.
                        // We do it after a short delay to not conflict with immediate updates
                        setTimeout(async () => {
                            await this.archiveChat(sessionId, chatJid);
                        }, 2000);
                    }
                }
            }
        });
    }

    private DEV_MODE = false; // Disabled to allow real messages

    async sendMessage(sessionId: string, to: string, content: AnyMessageContent | string) {
        if (this.DEV_MODE) {
            console.log(`[DEV_MODE] Session ${sessionId} would send to ${to}:`, content);
            return;
        }

        const session = this.sessions.get(sessionId);
        if (!session?.socket) {
            throw new Error(`Session ${sessionId} not active`);
        }

        // Handle Text vs Object
        const payload: AnyMessageContent = typeof content === 'string' ? { text: content } : content;

        // Ensure JID
        const jid = to.includes('@') ? to : `${to}@s.whatsapp.net`;

        await session.socket.sendMessage(jid, payload);

        // Update DB stats
        await this.fastify.db.update(sessions)
            .set({ totalMessagesSent: sql`${sessions.totalMessagesSent} + 1` })
            .where(eq(sessions.id, parseInt(sessionId)));
    }

    async sendPresenceUpdate(sessionId: string, to: string, type: 'composing' | 'paused' | 'recording') {
        const session = this.sessions.get(sessionId);
        if (!session || !session.socket) {
            console.warn(`[Baileys] sendPresenceUpdate: Session ${sessionId} not found`);
            return;
        }
        const jid = to.includes('@') ? to : `${to}@s.whatsapp.net`;
        console.log(`[Baileys] Sending presence '${type}' to ${jid} from session ${sessionId}`);
        await session.socket.sendPresenceUpdate(type, jid);
    }

    // Group Management
    private toJid(phoneOrJid: string) {
        return phoneOrJid.includes('@') ? phoneOrJid : `${phoneOrJid}@s.whatsapp.net`;
    }

    async createGroup(sessionId: string, subject: string, participants: string[]) {
        const session = this.sessions.get(sessionId);
        if (!session?.socket) throw new Error(`Session ${sessionId} not active`);

        const pJids = participants.map(p => this.toJid(p));
        return await session.socket.groupCreate(subject, pJids);
    }

    async getGroupMetadata(sessionId: string, jid: string) {
        const session = this.sessions.get(sessionId);
        if (!session?.socket) throw new Error(`Session ${sessionId} active`);
        return await session.socket.groupMetadata(jid);
    }

    async groupParticipantsUpdate(sessionId: string, jid: string, participants: string[], action: "add" | "remove" | "promote" | "demote") {
        const session = this.sessions.get(sessionId);
        if (!session?.socket) throw new Error(`Session ${sessionId} not active`);

        const pJids = participants.map(p => this.toJid(p));
        return await session.socket.groupParticipantsUpdate(jid, pJids, action);
    }

    async getGroupInviteCode(sessionId: string, jid: string) {
        const session = this.sessions.get(sessionId);
        if (!session?.socket) throw new Error(`Session ${sessionId} not active`);
        return await session.socket.groupInviteCode(jid);
    }

    async groupAcceptInvite(sessionId: string, code: string) {
        const session = this.sessions.get(sessionId);
        if (!session?.socket) throw new Error(`Session ${sessionId} not active`);
        return await session.socket.groupAcceptInvite(code);
    }

    async getJoinedGroups(sessionId: string) {
        const session = this.sessions.get(sessionId);
        if (!session?.socket) throw new Error(`Session ${sessionId} not active`);
        return await session.socket.groupFetchAllParticipating();
    }

    async archiveChat(sessionId: string, jid: string) {
        const session = this.sessions.get(sessionId);
        if (!session?.socket) {
            console.warn(`[Baileys] archiveChat: Session ${sessionId} not active`);
            return;
        }

        // Ensure JID
        const targetJid = jid.includes('@') ? jid : `${jid}@s.whatsapp.net`;

        try {
            console.log(`[Baileys] Archiving chat ${targetJid} for session ${sessionId}`);
            await session.socket.chatModify({
                archive: true,
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                lastMessages: [{ key: { remoteJid: targetJid } } as any] // Minimal requirement often
            }, targetJid);
        } catch (e) {
            console.error(`[Baileys] Failed to archive chat ${targetJid}:`, e);
        }
    }
}
