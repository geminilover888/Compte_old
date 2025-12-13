import { links, sessions, SessionMetadata, groupChats } from "../db/schema";
import * as fs from 'fs';
import * as path from 'path';

// Helper to load messages
let messagesCache: { en: { message: string }[]; cn: { message: string }[] } | null = null;
const getMessages = () => {
    if (messagesCache) return messagesCache;

    const load = (filename: string) => {
        try {
            const filePath = path.join(process.cwd(), 'src', 'data', 'messages', filename);
            const content = fs.readFileSync(filePath, 'utf-8');
            return JSON.parse(content);
        } catch (e) {
            console.error(`Failed to load messages from ${filename}`, e);
            return [{ message: "Hello!" }];
        }
    };

    messagesCache = {
        en: load('messages.json'),
        cn: load('messages_cn.json')
    };
    return messagesCache;
};

export type EnrichedLink = typeof links.$inferSelect & {
    sourceSession?: typeof sessions.$inferSelect | null;
    targetSession?: typeof sessions.$inferSelect | null;
    targetGroup?: typeof groupChats.$inferSelect | null;
    config: typeof links.$inferSelect['config'] & {
        nextMessageContent: string;
    }
};

export const enrichLink = (link: typeof links.$inferSelect & {
    sourceSession?: typeof sessions.$inferSelect | null;
    targetSession?: typeof sessions.$inferSelect | null;
    targetGroup?: typeof groupChats.$inferSelect | null;
}): EnrichedLink => {
    const meta = link.sourceSession?.metadata as SessionMetadata;
    const lang = meta?.language === 'cn' ? 'cn' : 'en';
    const msgs = getMessages()[lang];

    const config = (link.config || {}) as { nextMessageIndex?: number };
    const nextIndex = config.nextMessageIndex || 0;

    const message = msgs.length > 0
        ? msgs[nextIndex % msgs.length].message
        : "Hello!";

    return {
        ...link,
        config: {
            ...config,
            nextMessageContent: message
        }
    } as EnrichedLink;
};
