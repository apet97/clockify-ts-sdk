import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

import { getClockifyWebhookEvent, verifyClockifyWebhook } from "@apet97/clockify115-sdk/webhooks";

const CLOUDFLARED_START_TIMEOUT_MS = 35_000;
const NGROK_START_TIMEOUT_MS = 20_000;
const KILL_GRACE_MS = 2_000;
const READY_PING_TIMEOUT_MS = 7_000;
const CALLBACK_WAIT_MS = 45_000;

const maxBodyBytes = 16384;
const empty = { verified: false, matched: false, applied: false };

async function quickRelay(local) {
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
    const timeout = setTimeout(failure, CLOUDFLARED_START_TIMEOUT_MS);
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
        const grace = setTimeout(kill, KILL_GRACE_MS);
        try { await exited; }
        finally {
            clearTimeout(grace);
            process.off("exit", kill);
            rmSync(home, { recursive: true, force: true });
        }
    }
    try {
        return { origin: await ready.promise, close, readyDelays: [6000, 9000, 16000, 31000, 45000] };
    } catch {
        await close();
        throw new Error("relay_unavailable");
    } finally { clearTimeout(timeout); }
}

const ngrokHost = /\.(?:ngrok-free\.app|ngrok-free\.dev|ngrok\.app|ngrok\.io)$/;
const ngrokOrigin = /^https:\/\/[a-z0-9-]+\.(?:ngrok-free\.app|ngrok-free\.dev|ngrok\.app|ngrok\.io)$/;

async function ngrokRelay(local) {
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(local)) throw new Error("unexpected_receiver_address");
    const child = spawn("ngrok", ["http", new URL(local).host, "--inspect=false", "--log=stdout", "--log-format=json"], {
        stdio: ["ignore", "pipe", "pipe"], env: { HOME: process.env.HOME, PATH: process.env.PATH },
    });
    const ready = Promise.withResolvers();
    const failure = () => ready.reject(new Error("relay_unavailable"));
    const exited = new Promise((resolve) => child.once("close", resolve));
    const kill = () => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); };
    const timeout = setTimeout(failure, NGROK_START_TIMEOUT_MS);
    process.once("exit", kill);
    child.on("error", failure);
    child.once("close", failure);
    child.stderr.resume();
    createInterface({ input: child.stdout }).on("line", (line) => {
        let entry;
        try { entry = JSON.parse(line); } catch { return; }
        if (typeof entry?.url === "string" && ngrokOrigin.test(entry.url)) ready.resolve(entry.url);
    });
    async function close() {
        child.kill("SIGTERM");
        const grace = setTimeout(kill, KILL_GRACE_MS);
        try { await exited; }
        finally {
            clearTimeout(grace);
            process.off("exit", kill);
        }
    }
    try {
        return { origin: await ready.promise, close, readyDelays: [500, 1500, 3000, 5000] };
    } catch {
        await close();
        throw new Error("relay_unavailable");
    } finally { clearTimeout(timeout); }
}

async function defaultRelay(local) {
    if (process.env.CLOCKIFY_RELAY === "ngrok") return ngrokRelay(local);
    try {
        return await quickRelay(local);
    } catch (error) {
        if (error?.message !== "relay_unavailable") throw error;
        return ngrokRelay(local);
    }
}

export async function openReceiver(workspaceId, relay = defaultRelay) {
    const path = "/" + randomBytes(32).toString("hex");
    const readiness = randomBytes(20).toString("hex");
    const context = Promise.withResolvers();
    const received = Promise.withResolvers();
    let accepting = true;
    let busy = false;
    let transport;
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
        const url = transport.origin + path;
        const headers = ngrokHost.test(new URL(url).hostname) ? { "ngrok-skip-browser-warning": "1" } : {};
        let ready = false;
        for (const wait of transport.readyDelays ?? [0]) {
            if (wait) await delay(wait);
            try {
                const ping = await fetch(url + "/ready", { headers, redirect: "error", signal: AbortSignal.timeout(READY_PING_TIMEOUT_MS) });
                ready = ping.status === 204 && ping.headers.get("X-Sync-Ready") === readiness;
                await ping.body?.cancel();
                if (ready) break;
            } catch {
                continue;
            }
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
                const deadline = setTimeout(() => received.resolve(empty), CALLBACK_WAIT_MS);
                try { return await received.promise; }
                finally { accepting = false; clearTimeout(deadline); }
            },
        };
    } catch (error) {
        await close();
        throw error;
    }
}
