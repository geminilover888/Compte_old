import { AuthenticationState, BufferJSON, initAuthCreds, SignalDataTypeMap } from "baileys";
import { FastifyInstance } from "fastify";
import { authentications } from "../db/schema";
import { eq, and } from "drizzle-orm";

export const usePostgresAuthState = async (fastify: FastifyInstance, sessionId: number): Promise<{ state: AuthenticationState, saveCreds: () => Promise<void> }> => {

    // Helper to read JSON data safely
    const readData = async (key: string) => {
        try {
            const data = await fastify.db.query.authentications.findFirst({
                where: and(
                    eq(authentications.sessionId, sessionId),
                    eq(authentications.key, key)
                )
            });
            if (data?.value) {
                return JSON.parse(JSON.stringify(data.value), BufferJSON.reviver);
            }
            return null;
        } catch (error) {
            return null;
        }
    };

    // Helper to write JSON data
    const writeData = async (key: string, value: unknown) => {
        const jsonValue = JSON.parse(JSON.stringify(value, BufferJSON.replacer));

        await fastify.db.insert(authentications).values({
            sessionId,
            key,
            value: jsonValue
        }).onConflictDoUpdate({
            target: [authentications.sessionId, authentications.key],
            set: { value: jsonValue }
        });
    };

    // Helper to delete data
    const removeData = async (key: string) => {
        await fastify.db.delete(authentications).where(and(
            eq(authentications.sessionId, sessionId),
            eq(authentications.key, key)
        ));
    };


    const creds = await readData('creds') || initAuthCreds();

    return {
        state: {
            creds,
            keys: {
                get: async (type, ids) => {
                    const data: { [key: string]: SignalDataTypeMap[typeof type] } = {};
                    await Promise.all(ids.map(async (id) => {
                        const key = `${type}-${id}`;
                        let value = await readData(key);
                        if (type === 'app-state-sync-key' && value) {
                            value = BufferJSON.reviver('', value);
                        }
                        if (value) {
                            data[id] = value;
                        }
                    }));
                    return data;
                },
                set: async (data: any) => {
                    const tasks: Promise<void>[] = [];
                    for (const category in data) {
                        for (const id in data[category]) {
                            const value = data[category][id];
                            const key = `${category}-${id}`;
                            if (value) {
                                tasks.push(writeData(key, value));
                            } else {
                                tasks.push(removeData(key));
                            }
                        }
                    }
                    await Promise.all(tasks);
                }
            }
        },
        saveCreds: () => {
            return writeData('creds', creds);
        }
    }
}
