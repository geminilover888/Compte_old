import { relations } from "drizzle-orm";
import {
  boolean,
  doublePrecision,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  username: text("username").unique().notNull(),
  passwordHash: text("password_hash").notNull(),


  role: text("role").default("admin"), // admin | user
  metadata: jsonb("metadata").$type<{
    maxGroupJoin?: number;
  }>(),
  createdAt: timestamp("created_at").defaultNow(),
});


export interface SessionMetadata {
  language: 'en' | 'cn';
  internalChatConsent: boolean;
  readReceiptProbability: number;
  typeSpeedWPM: number;
  imageSendRatio: number;
  videoSendRatio: number;
  voiceSendRatio: number;
  reactionRatio: number;
  maxNewChatPerDay: number;
  sendSelfProbability: number;
  participatesInGroups: boolean;
  archiveAllChat: boolean;
  activityDistribution: Array<{
    startTime: string;
    endTime: string;
    intensity: number;
  }>;
  usePairingCode?: boolean;
}

export const sessions = pgTable("sessions", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").references(() => users.id),
  alias: text("alias"),

  isActive: boolean("is_active").default(true),
  isConnected: boolean("is_connected").default(false),
  isOwned: boolean("is_owned").default(true),
  fingerprint: text("fingerprint").notNull(),
  phoneNumber: text("phone_number").unique(),

  proxy: jsonb("proxy").$type<{
    host: string;
    port: number;
    username?: string;
    password?: string;
  }>(),

  totalMessagesSent: integer("total_messages_sent").default(0),
  totalMessagesReceived: integer("total_messages_received").default(0),

  metadata: jsonb("metadata").$type<SessionMetadata>(),

  createdAt: timestamp("created_at").defaultNow(),
});

export const sessionsRelations = relations(sessions, ({ one, many }) => ({
  owner: one(users, {
    fields: [sessions.ownerId],
    references: [users.id],
  }),
  outgoingLinks: many(links, { relationName: "sourceLink" }),
  incomingLinks: many(links, { relationName: "targetLink" }),
}));

export interface GroupChatMetadata {
  targetNumberOfUser: number;
}

export const groupChats = pgTable("group_chats", {
  id: serial("id").primaryKey(),
  groupChatId: text("group_chat_id"),
  subject: text("subject"),
  ownerId: integer("owner_id").references(() => users.id),
  metadata: jsonb("metadata").$type<GroupChatMetadata>(),
  createdAt: timestamp("created_at").defaultNow(),
});

export const groupChatsRelations = relations(groupChats, ({ many }) => ({
  links: many(links),
}));

export const links = pgTable("links", {
  id: serial("id").primaryKey(),
  sourceSessionId: integer("source_session_id")
    .references(() => sessions.id)
    .notNull(),
  linkType: text("link_type").notNull(), // 'dm' | 'group'
  targetSessionId: integer("target_session_id").references(() => sessions.id),
  targetGroupChatId: integer("target_group_chat_id").references(
    () => groupChats.id,
  ),
  config: jsonb("config").$type<{
    interactionStrength: number;
    relationshipDeviation?: number; // Added: Deviation factor for relationship change
    lastInteractionTime?: string;
    nextInteractionScheduled: string;
    nextMessageIndex?: number;
    messagesRemainingInTurn?: number;
    hasReceivedMessage?: boolean;
    lastMessageFrom?: 'me' | 'other';
  }>(),
});

export const linksRelations = relations(links, ({ one, many }) => ({
  sourceSession: one(sessions, {
    fields: [links.sourceSessionId],
    references: [sessions.id],
    relationName: "sourceLink",
  }),
  targetSession: one(sessions, {
    fields: [links.targetSessionId],
    references: [sessions.id],
    relationName: "targetLink",
  }),
  targetGroup: one(groupChats, {
    fields: [links.targetGroupChatId],
    references: [groupChats.id],
  }),
  messageLogs: many(messageLogs),
}));

// Message Logs table - tracks all outgoing messages
export const messageLogs = pgTable("message_logs", {
  id: serial("id").primaryKey(),
  linkId: integer("link_id").references(() => links.id).notNull(),
  messageType: text("message_type").notNull(), // 'text' | 'image' | 'video' | 'voice'
  createdAt: timestamp("created_at").defaultNow(),
});

export const messageLogsRelations = relations(messageLogs, ({ one }) => ({
  link: one(links, {
    fields: [messageLogs.linkId],
    references: [links.id],
  }),
}));

export const globalConfig = pgTable("global_config", {
  id: serial("id").primaryKey(),
  minMessageInterval: integer("min_message_interval").default(1000),
  maxMessageInterval: integer("max_message_interval").default(5000),

  maxConsecutiveMessageCount: integer("max_consecutive_msg_count").default(5),
  maxGroupMembers: integer("max_group_members").default(50),
  scalingFactor: doublePrecision("scaling_factor").default(1.5),
  scalingCeiling: integer("scaling_ceiling").default(60),
  scalingCeilingIncrement: integer("scaling_ceiling_increment").default(10),
  initialSessionLinks: integer("initial_session_links").default(2),
  maxLinksPerUser: integer("max_links_per_user").default(100),

  // Default Proxy Configuration
  proxyHost: text("proxy_host"),
  proxyPort: integer("proxy_port"),
  proxyUsername: text("proxy_username"),
  proxyPassword: text("proxy_password"),

  isGroupServiceRunning: boolean("is_group_service_running").default(true),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const authentications = pgTable("authentications", {
  id: serial("id").primaryKey(),
  sessionId: integer("session_id")
    .references(() => sessions.id)
    .notNull(),
  key: text("key").notNull(),
  value: jsonb("value").notNull(),
}, (t) => ({
  uniqueKey: uniqueIndex("authentications_session_id_key_unique").on(t.sessionId, t.key)
}));

export const authenticationsRelations = relations(authentications, ({ one }) => ({
  session: one(sessions, {
    fields: [authentications.sessionId],
    references: [sessions.id],
  }),
}));
