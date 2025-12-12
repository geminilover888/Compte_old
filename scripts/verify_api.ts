import * as dotenv from "dotenv";
dotenv.config();

const API_URL = "http://localhost:3999";
const API_KEY = process.env.API_SECRET || "default_dev_secret";

async function main() {
    const headers = {
        "x-api-key": API_KEY,
        "Content-Type": "application/json",
    };

    console.log("Verifying Message Logs API...");

    // 0. Check Root (Connectivity)
    try {
        console.log(`0. Checking Root ${API_URL}/`);
        const rootRes = await fetch(`${API_URL}/`);
        console.log(`   Root Status: ${rootRes.status}`);
        if (rootRes.ok) {
            const rootData = await rootRes.json();
            console.log("   Root Data:", rootData);
        } else {
            try {
                const text = await rootRes.text();
                console.log("   Root Text:", text.substring(0, 100));
            } catch { }
        }
    } catch (e) {
        console.error("   FAILED to connect to root:", (e as Error).message);
        // If connection failed, likely server is down or wrong port
        return;
    }

    // 1. Check Sessions (Verify API is reachable)
    console.log("1. Checking Sessions reachability...");
    const sessionsRes = await fetch(`${API_URL}/admin/sessions`, { headers });
    if (!sessionsRes.ok) {
        throw new Error(`Failed to list sessions: ${sessionsRes.status} ${sessionsRes.statusText}`);
    }
    const sessions = await sessionsRes.json();
    console.log("   Sessions found:", Array.isArray(sessions) ? sessions.length : "Invalid response");

    // 2. List Message Logs
    console.log("2. GET /admin/message-logs");
    const logsRes = await fetch(`${API_URL}/admin/message-logs`, { headers });
    if (!logsRes.ok) {
        if (logsRes.status === 404) {
            console.error("   FAILED: 404 Not Found. Route not registered.");
        } else {
            throw new Error(`Failed to list logs: ${logsRes.status} ${logsRes.statusText}`);
        }
    } else {
        const logs = await logsRes.json();
        console.log("   Success! Logs count:", Array.isArray(logs) ? logs.length : "Invalid response");

        if (Array.isArray(logs) && logs.length > 0) {
            console.log("   Sample log:", logs[0]);
        } else {
            console.log("   No logs found yet (expected if no messages sent recently).");
        }
    }

    // 3. Clear Stats (if sessions exist)
    if (Array.isArray(sessions) && sessions.length > 0) {
        const session = sessions[0];
        console.log(`3. Testing Clear Stats on Session ID: ${session.id}`);

        const clearRes = await fetch(`${API_URL}/admin/sessions/${session.id}/clear-stats`, {
            method: "POST",
            headers,
            body: "{}"
        });

        if (!clearRes.ok) {
            const err = await clearRes.text();
            throw new Error(`Failed to clear stats: ${clearRes.status} ${err}`);
        }

        const clearData = await clearRes.json();
        console.log("   Clear success:", clearData.success);

        // Verify stats are 0
        const verifyRes = await fetch(`${API_URL}/admin/sessions/${session.id}`, { headers });
        const verifyData = await verifyRes.json();

        console.log(`   Verification: Sent=${verifyData.totalMessagesSent}, Recv=${verifyData.totalMessagesReceived}`);

        if (verifyData.totalMessagesSent === 0 && verifyData.totalMessagesReceived === 0) {
            console.log("   PASSED: Stats cleared successfully.");
        } else {
            console.error("   FAILED: Stats not cleared.");
        }

    } else {
        console.log("   No sessions found to test clear-stats.");
    }
}

main().catch(console.error);
