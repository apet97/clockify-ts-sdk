// Optional, single-event receiver for the manual workspace proof. Never print addresses,
// inbound data, subprocess output or application credentials. No other local service is exposed.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { getClockifyWebhookEvent, verifyClockifyWebhook } from "@apet97/clockify115-sdk/webhooks";

const maxBodyBytes = 16384;
const empty = { verified: false, matched: false, applied: false };

// Cloudflared never receives the Clockify API keys, account configuration or ambient environment.
// The HTTPS relay forwards only to a dedicated loopback listener with a single random path.
export async function quickRelay(local) {
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(local)) throw new Error("unexpected_receiver_address");
    const home = mkdtempSync(join(tmpdir(), "clockify-callback-"));
    const child = spawn("cloudflared", ["tunnel", "--no-autoupdate", "--protocol", "http2",
        "--metrics", "127.0.0.1:0", "--url", local], {
        stdio: ["ignore", "ignore", "pipe"], cwd: home, env: { HOME: home, PATH: process.env.PATH },
    });
    const ready = Promise.withResolvers();
    const failure = () => ready.reject(new Error("relay_unavailable"));
    const exited = new Promise((resolve) => child.once("close", resolve));
    const kill = () => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); };
    const timeout = setTimeout(failure, 35000);
    process.once("exit", kill);
    child.on("error", failure);
    child.once("close", failure);
    let url;
    let connected = false;
    child.stderr.on("data", (buf) => {
        const line = buf.toString("utf8");
        url ??= line.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com(?=\s|$)/)?.[0];
        if (line.includes("Registered tunnel connection")) connected = true;
        if (url && connected) ready.resolve(url);
    });
    async function close() {
        child.kill("SIGTERM");
        const grace = setTimeout(kill, 2000);
        try { await exited; }
        finally {
            clearTimeout(grace);
            process.off("exit", kill);
            rmSync(home, { recursive: true, force: true });
        }
    }
    try {
        return { origin: await ready.promise, close };
    } catch {
        await close();
        throw new Error("relay_unavailable");
    } finally { clearTimeout(timeout); }
}

export async function openReceiver(workspaceId, relay = quickRelay) {
    const path = "/" + randomBytes(32).toString("hex");
    const readiness = randomBytes(20).toString("hex");
    const context = Promise.withResolvers();
    const received = Promise.withResolvers();
    let accepting = true;
    let busy = false;
    let transport;
    // A callback can arrive before the response to the triggering POST.
    async function handle(request, response) {
        const reply = (code) => { response.writeHead(code, { Connection: "close" }); response.end(); };
        if (accepting && request.url === path + "/ready" && request.method === "GET") {
            response.setHeader("Cache-Control", "no-store");
            response.setHeader("X-Sync-Ready", readiness);
            return reply(204);
        }
        if (request.url !== path || request.method !== "POST" || !accepting) return reply(404);
        const target = await context.promise;
        if (!target || !accepting) return reply(410);
        const { hook, tag, engine } = target;
        const { headers } = request;
        const expectedToken = hook.authToken;
        if (!verifyClockifyWebhook({ expectedToken, headers })) return reply(401);
        if (getClockifyWebhookEvent(headers) !== "NEW_TAG") return reply(400);
        const chunks = [];
        let size = 0;
        for await (const chunk of request) {
            size += chunk.length;
            if (size > maxBodyBytes) return reply(413);
            chunks.push(chunk);
        }
        const payload = Buffer.concat(chunks).toString("utf8");
        let data;
        try { data = JSON.parse(payload); } catch { return reply(400); }
        if (data?.id !== tag.id || data.name !== tag.name ||
            (data.workspaceId !== undefined && data.workspaceId !== workspaceId)) return reply(400);
        if (busy || !accepting) return reply(409);
        busy = true;
        let applied = false;
        const receiver = engine.webhooks({
            expectedToken, maxBodyBytes,
            onResult(result) { applied = result.created.some((row) => row.kind === "tags" && row.id === tag.id); },
        });
        const receipt = await receiver.receive({ headers, payload });
        accepting = false;
        reply(receipt.status);
        received.resolve({ verified: true, matched: true, applied: receipt.status === 200 && applied });
    }
    const server = createServer({ maxHeaderSize: 16384, requestTimeout: 15000 }, (request, response) => {
        void handle(request, response).catch(() => {
            if (!response.headersSent) response.writeHead(500);
            response.end();
        });
    });
    server.maxConnections = 4;
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    async function close() {
        accepting = false;
        context.resolve(null);
        received.resolve(empty);
        server.close();
        server.closeAllConnections();
        await transport?.close();
    }
    try {
        transport = await relay("http://127.0.0.1:" + server.address().port);
        // Registration may precede public DNS. Require a response from this instance
        // over the actual HTTPS route before registering any Clockify subscription.
        const url = transport.origin + path;
        let ready = false;
        for (const wait of (relay === quickRelay ? [6000, 9000, 16000, 31000, 45000] : [0])) {
            if (wait) await delay(wait);
            try {
                const ping = await fetch(url + "/ready", { redirect: "error", signal: AbortSignal.timeout(7000) });
                ready = ping.status === 204 && ping.headers.get("X-Sync-Ready") === readiness;
                await ping.body?.cancel();
                if (ready) break;
            } catch { /* Never log a relay address or a network error containing it. */ }
        }
        if (!ready) throw new Error("relay_not_ready");
        return {
            url, close,
            async accept({ hook, tag, engine }) {
                if (!hook?.authToken?.trim() || !tag?.id || !tag.name?.startsWith("zz-sdk-test-") ||
                    (tag.workspaceId && tag.workspaceId !== workspaceId) || (hook.workspaceId && hook.workspaceId !== workspaceId)) {
                    throw new Error("invalid_callback_target");
                }
                context.resolve({ hook, tag, engine });
                const deadline = setTimeout(() => received.resolve(empty), 45000);
                try { return await received.promise; }
                finally { accepting = false; clearTimeout(deadline); }
            },
        };
    } catch (error) {
        await close();
        throw error;
    }
}
