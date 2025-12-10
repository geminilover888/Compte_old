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
} from "drizzle-orm/pg-core";

export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  username: text("username").unique().notNull(),
  passwordHash: text("password_hash").notNull(),
  apiKey: text("api_key").unique(),

  role: text("role").default("admin"), // admin | user
  createdAt: timestamp("created_at").defaultNow(),
});

export const sessions = pgTable("sessions", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").references(() => users.id),

  isActive: boolean("is_active").default(true),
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

  activityDistribution: jsonb("activity").$type<
    Array<{
      startTime: string;
      endTime: string;
      intensity: number;
    }>
  >(),

  metadata: jsonb("metadata").$type<{
    internalChatConsent: boolean;
    readReceiptProbability: number;
    typeSpeedWPM: number;
    mediaSendRatio: number;
    voiceSendRatio: number;
    reactionRatio: number;
    maxNewChatPerDay: number;
    willSendSelf: boolean;
    participatesInGroups: boolean;
  }>(),

  createdAt: timestamp("created_at").defaultNow(),
});

export const sessionsRelations = relations(sessions, ({ one, many }) => ({
  owner: one(users, {
    fields: [sessions.ownerId],
    references: [users.id],
  }),
  links: many(links),
}));

export const groupChats = pgTable("group_chats", {
  id: serial("id").primaryKey(),
  groupChatId: integer("group_chat_id"),
  ownerId: integer("owner_id").references(() => users.id),
  createdAt: timestamp("created_at").defaultNow(),
});

export const groupChatsRelations = relations(groupChats, ({ many }) => ({
  links: many(links),
}));

export const links = pgTable("links", {
  id: serial("id").primaryKey(),
  sourceSessionId: integer("source_session_id")s
    .references(() => sessions.id)
    .notNull(),
  linkType: text("link_type").notNull(), // 'dm' | 'group'
  targetSessionId: integer("target_session_id").references(() => sessions.id),
  targetGroupChatId: integer("target_group_chat_id").references(
    () => groupChats.id,
  ),
  config: jsonb("config").$type<{
    interactionStrength: number;
    lastInteractionTime?: string;
    nextInteractionScheduled: string;
  }>(),
});

export const linksRelations = relations(links, ({ one }) => ({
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
}));

export const globalConfig = pgTable("global_config", {
  id: serial("id").primaryKey(),
  minMessageInterval: integer("min_message_interval").default(1000),
  maxMessageInterval: integer("max_message_interval").default(5000),
  maxMessagesPerTurn: integer("max_messages_per_turn").default(3),
  maxConsecutiveMessageCount: integer("max_consecutive_msg_count").default(5),
  maxGroupMembers: integer("max_group_members").default(50),
  scalingFactor: doublePrecision("scaling_factor").default(1.0),
  updatedAt: timestamp("updated_at").defaultNow(),
});
