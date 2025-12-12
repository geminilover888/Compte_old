
import { SessionMetadata } from "../db/schema";


// Helper for random number in range
const randomRange = (min: number, max: number, decimals: number = 2) => {
    const raw = Math.random() * (max - min) + min;
    return parseFloat(raw.toFixed(decimals));
};



export const generateSessionConfig = (useProxy: boolean = true): Partial<SessionMetadata> => { // Returns metadata part

    // 1. Browser / Fingerprint
    // We don't store browser in metadata inside schema explicitly usually, it's passed to makeWASocket
    // But we can store it in metadata if needed for reference, or just return it separately?
    // The Schema `metadata` has defined fields. We should stick to those.
    // However, the `sessions` table has `fingerprint` column. We will handle that in the route.

    // 2. Ratios
    const imageSendRatio = randomRange(0, 0.1, 3);
    const videoSendRatio = randomRange(0, 0.05, 3);
    const voiceSendRatio = randomRange(0, 0.2, 3);
    const reactionRatio = randomRange(0, 0.35, 3);
    const readReceiptProbability = randomRange(0.1, 0.5, 2);
    const typeSpeedWPM = Math.floor(randomRange(50, 120, 0));
    const sendSelfProbability = randomRange(0, 0.2, 2);

    // 3. Activity Distribution (GMT+8)
    // Goal: Mimic human behavior. Sleep ~5am - 10am (GMT+8) ?? Or Sleep 11PM - 7AM?
    // User said: "maybe sleep late 5am, but must mimic human behavior"
    // Let's assume a "Night Owl" or "Standard" profile?
    // We'll generate a few activity windows.
    // Timezone: GMT+8.
    // Sleep: random start between 00:00 and 04:00. End between 07:00 and 10:00.
    // We will generate "Active" windows.
    // E.g. Active 10:00 - 02:00 (+1 day).
    // Or split into : Morning (10-14), Afternoon (15-19), Night (21-03).

    const activityDistribution: Array<{ startTime: string; endTime: string; intensity: number }> = [];

    // Let's create 2 main windows:
    // Window 1: Start 09:00-11:00. End 17:00-19:00 (Work/Day)
    // Window 2: Start 20:00-22:00. End 01:00-04:00 (Night)

    const w1StartH = Math.floor(randomRange(9, 11, 0));
    const w1EndH = Math.floor(randomRange(17, 19, 0));

    const w2StartH = Math.floor(randomRange(20, 22, 0));
    const w2EndH = Math.floor(randomRange(1, 4, 0)); // Next day implied if smaller? Our logic handles time ranges?
    // Our logic in WarmingService uses simple HH:mm comparison.
    // If Start < End: Normal window.
    // If Start > End: Cross-midnight? Our logic `current >= start && current < end` fails for cross-midnight.
    // We MUST allow cross-midnight or split it.
    // To be safe, we split cross-midnight into 20:00-23:59 and 00:00-04:00.

    // Day Window
    activityDistribution.push({
        startTime: `${w1StartH.toString().padStart(2, '0')}:${randomRange(0, 59, 0).toFixed(0).padStart(2, '0')}`,
        endTime: `${w1EndH.toString().padStart(2, '0')}:${randomRange(0, 59, 0).toFixed(0).padStart(2, '0')}`,
        intensity: randomRange(0.6, 1.0, 2)
    });

    // Night Window Part 1 (until 23:59)
    activityDistribution.push({
        startTime: `${w2StartH.toString().padStart(2, '0')}:${randomRange(0, 59, 0).toFixed(0).padStart(2, '0')}`,
        endTime: "23:59",
        intensity: randomRange(0.7, 1.0, 2) // Often higher activity at night for personal chat
    });

    // Night Window Part 2 (00:00 until Sleep)
    if (w2EndH > 0) {
        activityDistribution.push({
            startTime: "00:00",
            endTime: `${w2EndH.toString().padStart(2, '0')}:${randomRange(0, 59, 0).toFixed(0).padStart(2, '0')}`,
            intensity: randomRange(0.3, 0.8, 2) // Tapering off
        });
    }

    // Sort by startTime? Not strictly required but good.
    activityDistribution.sort((a, b) => a.startTime.localeCompare(b.startTime));

    return {
        language: 'en', // Fixed as per req
        internalChatConsent: false, // Fixed
        readReceiptProbability,
        typeSpeedWPM,
        imageSendRatio,
        videoSendRatio,
        voiceSendRatio,
        reactionRatio,
        maxNewChatPerDay: 30,
        sendSelfProbability,
        participatesInGroups: true,
        archiveAllChat: true,
        usePairingCode: false,
        activityDistribution
    };
};
