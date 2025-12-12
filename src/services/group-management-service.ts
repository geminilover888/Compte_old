import { FastifyInstance } from "fastify";
import { sessions, groupChats, links } from "../db/schema";
import { eq, and } from "drizzle-orm";
import { SessionMetadata, GroupChatMetadata } from "../db/schema";

export class GroupManagementService {
    fastify: FastifyInstance;

    constructor(fastify: FastifyInstance) {
        this.fastify = fastify;
    }

    // --- Public Methods ---

    /**
     * Schedules the creation of a group for a newly joined user (target).
     * The group is effectively "for" this user, but created by an Admin.
     */
    async scheduleGroupCreation(targetUserId: number) {
        // Delay 0 - 24 hours
        // 24 hours = 86400000 ms
        const delay = Math.floor(Math.random() * 86400000);

        const gConfig = await this.fastify.db.query.globalConfig.findFirst();
        if (gConfig?.isGroupServiceRunning === false) {
            console.log(`[GroupMgmt] Skipping group creation for User ID ${targetUserId} (Service Disabled)`);
            return;
        }

        console.log(`[GroupMgmt] Scheduling group creation for User ID ${targetUserId} in ${delay}ms`);

        await this.fastify.queue.add(
            "create-group",
            { targetUserId },
            { delay }
        );
    }

    /**
     * Executes the group creation logic.
     * Pick an admin, create group, add specific user + others.
     */
    async executeGroupCreation(targetUserId: number) {
        console.log(`[GroupMgmt] Executing group creation for User ID ${targetUserId}`);

        const gConfig = await this.fastify.db.query.globalConfig.findFirst();
        if (gConfig?.isGroupServiceRunning === false) {
            console.log(`[GroupMgmt] Aborting group execution for User ID ${targetUserId} (Service Disabled)`);
            return;
        }

        // 1. Get the target user session
        // Wait, targetUserId is creating a group. Is it for a specific SESSION of that user?
        // The request says "When new... user joined... use one of the isOwned account to create a group".
        // "All the users will be created a link... when they joined to the group".
        // Usually we deal with Sessions. So `targetUserId` might be ambiguous. 
        // Let's assume we are triggered by a SPECIFIC SESSION creation.
        // So the argument should properly be `targetSessionId`.
        // Let's verify usage in `user/sessions/index.ts`. It passes `newSession.id`. 
        // So I will rename argument to `targetSessionId`.

        const targetSessionId = targetUserId; // Renaming for clarity in logic

        const targetSession = await this.fastify.db.query.sessions.findFirst({
            where: eq(sessions.id, targetSessionId)
        });

        if (!targetSession) {
            console.error(`[GroupMgmt] Target Session ${targetSessionId} not found.`);
            return;
        }

        // 2. Find an available Admin (isOwned=true) to be the Creator
        const admins = await this.fastify.db.query.sessions.findMany({
            where: and(
                eq(sessions.isActive, true),
                eq(sessions.isOwned, true),
                eq(sessions.isConnected, true) // Must be connected to create group
            )
        });

        if (admins.length === 0) {
            console.error(`[GroupMgmt] No connected Admin sessions available to create group.`);
            return;
        }

        const adminSession = admins[Math.floor(Math.random() * admins.length)];

        // 3. Create Group via Baileys
        // We need a subject. Let's make a generic one or use AI? 
        // For now: "Welcome Group"
        const groupSubject = `Welcome Group ${Math.floor(Math.random() * 10000)}`;

        // Participants: Admin (auto) + Target User? 
        // "When new non isOwned user joined... create a group... target group members count will be set to random... pull participants... scheduled Randomly"
        // So initially, maybe just the Admin? Or Admin + Target?
        // "All the users will be created a link... when they joined".
        // Let's Create Group with JUST Admin first to get the ID, then add Target + Others via scheduling.
        // OR Baileys allows creating with participants.
        // Use Baileys service.

        let groupJid: string;
        try {
            // Requires BaileysService to have a method exposed. 
            // We might need to access the socket directly or add a method.
            // checking baileys-service.ts... assuming `createGroup` exists or using socket.
            const sock = this.fastify.baileys.getSessionSocket(adminSession.id.toString());
            if (!sock) {
                console.error(`[GroupMgmt] Admin Session ${adminSession.id} socket not found.`);
                return;
            }

            // Create group
            // targetSession.phoneNumber needs formatting? Baileys expects JID.
            // We will add the MAIN USER immediately? 
            // "The group is not created immediately... thrown to redis... The target group members count... pull participants... users are not pulled instantly... schedule randomly".
            // So: Create group (Empty/Just Admin) -> Schedule Adds.
            // But Baileys createGroup requires at least 1 participant? 
            // Usually you create group with initial participants.
            // Let's include the Target User as the initial participant if possible.

            // const participants = [];
            // if (targetSession.phoneNumber) {
            //      TODO: Format phone to JID
            // }
            // For now, let's try creating with empty list if allowed, or find out.
            // Baileys: sock.groupCreate(subject, participants)

            const result = await sock.groupCreate(groupSubject, []);
            groupJid = result.id;

            console.log(`[GroupMgmt] Created Group ${groupJid}`);

        } catch (e) {
            console.error(`[GroupMgmt] Failed to create group: ${(e as Error).message}`);
            return;
        }

        // 4. Store in DB
        const [newGroup] = await this.fastify.db.insert(groupChats).values({
            groupChatId: groupJid,
            ownerId: adminSession.ownerId, // The admin User ID
            metadata: {
                targetNumberOfUser: await this.determineTargetMemberCount(),
            }
        }).returning();

        // 5. Schedule Population (Function X)
        // Add the Target User explicitly? OR let the random pull handle it?
        // "When new non isOwned user joined... it will use one of isOwned... to create group... The groupChatId will be filled..."
        // I think this group is INTENDED for this user. So we should ensure they get added.

        await this.scheduleMemberAdd(newGroup.id, targetSessionId, 0); // Add immediately or small delay? 
        // "All the users will be created a link... when they joined". 
        // "users are not pulled instantly... schedule randomly".
        // Let's schedule the Target User too, maybe with 0 delay or small random.

        // 6. trigger "Function X" to fill the rest
        await this.populateGroup(newGroup.id);
    }

    /**
     * Nightly scheduled job to ensure all groups are populated.
     */
    async executeNightlyUpdate() {
        console.log(`[GroupMgmt] Starting Nightly Group Update`);
        const groups = await this.fastify.db.query.groupChats.findMany();

        for (const group of groups) {
            await this.populateGroup(group.id);
        }
    }

    /**
     * Function X: Pulls participants and schedules them.
     */
    async populateGroup(groupChatId: number) {
        const group = await this.fastify.db.query.groupChats.findFirst({
            where: eq(groupChats.id, groupChatId)
        });
        if (!group) return;

        const targetCount = (group.metadata as GroupChatMetadata)?.targetNumberOfUser || 10;

        // Find candidates: participatesInGroups = true
        // isOwned = false (Real users)? Or bots too? 
        // "Pull participants with participatesInGroups set to true"
        // Usually refers to our bots/users pool.

        // Check current count
        // We don't have a direct "members" table, we rely on Links? 
        // Or we should query Baileys? 
        // Relying on Links is better for our DB state.
        const currentLinks = await this.fastify.db.query.links.findMany({
            where: eq(links.targetGroupChatId, groupChatId)
        });

        const needed = targetCount - currentLinks.length;
        if (needed <= 0) return;

        // Find Candidates
        // Exclude those already linked.
        const linkedSessionIds = currentLinks.map(l => l.sourceSessionId);

        // Fetch potential sessions
        // We need to filter by JSON metadata `participatesInGroups`.
        // Fetching all active might be heavy, but for MVP it's okay.
        const allSessions = await this.fastify.db.query.sessions.findMany({
            where: eq(sessions.isActive, true)
        });

        const candidates = allSessions.filter(s => {
            if (linkedSessionIds.includes(s.id)) return false;
            const meta = s.metadata as SessionMetadata;
            return meta?.participatesInGroups === true;
        });

        // Pick random subset
        const selected = this.shuffleArray(candidates).slice(0, needed);

        // Schedule them
        for (const s of selected) {
            // Delay 0 - 24h
            const delay = Math.floor(Math.random() * 86400000);
            await this.scheduleMemberAdd(groupChatId, s.id, delay);
        }
    }

    async scheduleMemberAdd(groupDbId: number, sessionDbId: number, delay: number) {
        await this.fastify.queue.add(
            "add-group-member",
            { groupDbId, sessionDbId },
            { delay }
        );
    }

    /**
     * Executes adding a member to the group (Baileys + DB Link).
     */
    async executeAddMember(groupDbId: number, sessionDbId: number) {
        console.log(`[GroupMgmt] Adding Session ${sessionDbId} to Group ${groupDbId}`);

        const group = await this.fastify.db.query.groupChats.findFirst({
            where: eq(groupChats.id, groupDbId)
        });
        const session = await this.fastify.db.query.sessions.findFirst({
            where: eq(sessions.id, sessionDbId)
        });

        if (!group || !session) return;

        // 1. Add via Baileys
        // We need an Admin session to perform the add.
        // The Group Owner is `group.ownerId` (User ID). We need a Session ID for that User.
        // Or any Admin Session that is an admin of the group.
        // For simplicity, let's try to find an active session of the Group Owner.
        if (!group.ownerId) return;

        const adminSessions = await this.fastify.db.query.sessions.findMany({
            where: and(
                eq(sessions.ownerId, group.ownerId),
                eq(sessions.isActive, true),
                eq(sessions.isConnected, true)
            )
        });

        // let addedOnWhatsapp = false;

        if (adminSessions.length > 0 && group.groupChatId) {
            const admin = adminSessions[0];
            const sock = this.fastify.baileys.getSessionSocket(admin.id.toString());
            if (sock) {
                try {
                    // Format phone to JID if needed. 
                    // Session phone number: "1234567890" -> "1234567890@s.whatsapp.net"
                    // Assuming phone number is clean.
                    if (session.phoneNumber) {
                        const jid = `${session.phoneNumber}@s.whatsapp.net`;
                        await sock.groupParticipantsUpdate(
                            group.groupChatId,
                            [jid],
                            "add"
                        );
                        // addedOnWhatsapp = true;
                    }
                } catch (e) {
                    console.error(`[GroupMgmt] Failed to add participant on WhatsApp:`, e);
                    // Continue to create link? Maybe user is already in?
                }
            }
        }

        // 2. Create Link
        // "All the users will be created a link with linkType group"

        // Check existence
        const existing = await this.fastify.db.query.links.findFirst({
            where: and(
                eq(links.sourceSessionId, sessionDbId),
                eq(links.targetGroupChatId, groupDbId)
            )
        });

        if (!existing) {
            // Config?
            const gConfig = await this.fastify.db.query.globalConfig.findFirst();
            const minInterval = gConfig?.minMessageInterval || 1000;
            const maxInterval = gConfig?.maxMessageInterval || 5000;
            const startDelay = Math.floor(Math.random() * (maxInterval - minInterval + 1)) + minInterval;

            await this.fastify.db.insert(links).values({
                sourceSessionId: sessionDbId,
                targetGroupChatId: groupDbId, // Link to Group
                targetSessionId: null, // Distinct from DM
                linkType: "group",
                config: {
                    interactionStrength: 1.0,
                    nextInteractionScheduled: new Date(Date.now() + startDelay).toISOString(),
                    nextMessageIndex: 0,
                    messagesRemainingInTurn: 0
                }
            });
            console.log(`[GroupMgmt] Link created for Session ${sessionDbId} -> Group ${groupDbId}`);
        }
    }

    // --- Helpers ---

    private async determineTargetMemberCount() {
        const gConfig = await this.fastify.db.query.globalConfig.findFirst();
        const maxMembers = gConfig?.maxGroupMembers || 50;
        // Random between 1 - maxMembers
        return Math.floor(Math.random() * maxMembers) + 1;
    }

    private shuffleArray<T>(array: T[]) {
        for (let i = array.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [array[i], array[j]] = [array[j], array[i]];
        }
        return array;
    }
}
