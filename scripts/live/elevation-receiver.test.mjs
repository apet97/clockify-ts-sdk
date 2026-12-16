import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createTestDelivery, createWebhookReceiver } from "@apet97/clockify115-sdk/webhooks";
import { openReceiver } from "./elevation-receiver.mjs";

test("only the intended signed tag can refresh storage, even if it arrives before the create response", async () => {
    const workspaceId = "0".repeat(24);
    const hook = { authToken: randomUUID(), workspaceId };
    const tag = { id: "1".repeat(24), name: "zz-sdk-test-inbound", workspaceId };
    const delivered = [];
    const engine = {
        webhooks({ expectedToken, onResult }) {
            return createWebhookReceiver({ expectedToken, handlers: {}, onUnhandled({ event, payload }) {
                delivered.push([event, payload.id]);
                onResult({ created: [{ kind: "tags", id: payload.id }] });
            } });
        },
    };
    let stopped = false;
    const listener = await openReceiver(workspaceId, async (origin) => ({ origin, close() { stopped = true; } }));
    const post = (token = hook.authToken, payload = tag, event = "NEW_TAG") =>
        fetch(listener.url, { method: "POST", ...createTestDelivery({ token, payload, event }) });
    try {
        assert.equal((await fetch(listener.url)).status, 404);
        const early = post(randomUUID());
        const receipt = listener.accept({ hook, tag, engine });
        assert.equal((await early).status, 401);
        assert.equal((await post(undefined, { ...tag, workspaceId: "2".repeat(24) })).status, 400);
        assert.equal((await post(undefined, { ...tag, name: tag.name + "-other" })).status, 400);
        assert.equal((await post(undefined, tag, "TAG_UPDATED")).status, 400);
        assert.equal((await post(undefined, { ...tag, note: "a".repeat(17000) })).status, 413);
        assert.equal((await post()).status, 200);
        assert.deepEqual(await receipt, { verified: true, matched: true, applied: true });
        assert.equal((await post()).status, 404);
        assert.deepEqual(delivered, [["NEW_TAG", tag.id]]);
    } finally { await listener.close(); }
    assert.equal(stopped, true);
});

test("relay setup failure closes the loopback service", async () => {
    let local;
    await assert.rejects(openReceiver("0".repeat(24), async (origin) => {
        local = origin;
        throw new Error("not_connected");
    }), /not_connected/);
    await assert.rejects(fetch(local));
});

async function withRelays(t, execute) {
    const bin = mkdtempSync(join(tmpdir(), "relay-test-"));
    const env = { PATH: process.env.PATH, CLOCKIFY_RELAY: process.env.CLOCKIFY_RELAY };
    const script = (name, body) => {
        writeFileSync(join(bin, name), "#!" + process.execPath + "\n" + body);
        chmodSync(join(bin, name), 0o755);
    };
    script("cloudflared", `require("node:fs").writeFileSync(${JSON.stringify(join(bin, "tried"))}, ""); process.exit(1);`);
    script("ngrok", `
        const { writeFileSync } = require("node:fs");
        if (process.argv[2] !== "http" || !/^127\\.0\\.0\\.1:\\d+$/.test(process.argv[3]) ||
            Object.keys(process.env).some((name) => /CLOCKIFY/.test(name))) process.exit(1);
        console.log("not json");
        console.log(JSON.stringify({ url: "https://example.com" }));
        console.log(JSON.stringify({ msg: "started tunnel", url: "https://synthetic.ngrok-free.app" }));
        process.on("SIGTERM", () => { writeFileSync(${JSON.stringify(join(bin, "stopped"))}, ""); process.exit(0); });
        setInterval(() => {}, 1000);`);
    const direct = globalThis.fetch;
    const pings = [];
    t.mock.method(globalThis, "fetch", (input, init) => {
        const url = new URL(input);
        if (url.hostname !== "synthetic.ngrok-free.app") return direct(input, init);
        pings.push(new Headers(init.headers).get("ngrok-skip-browser-warning"));
        return Promise.reject(new Error("offline"));
    });
    process.env.PATH = bin + ":" + env.PATH;
    try {
        await execute({ bin, pings });
    } finally {
        for (const [name, value] of Object.entries(env)) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
        rmSync(bin, { recursive: true, force: true });
    }
}

for (const [mode, tried] of [["ngrok", false], [undefined, true]]) {
    test(`ngrok serves as the ${tried ? "fallback" : "selected"} relay and stops with the receiver`, async (t) => {
        await withRelays(t, async ({ bin, pings }) => {
            if (mode) process.env.CLOCKIFY_RELAY = mode;
            else delete process.env.CLOCKIFY_RELAY;
            await assert.rejects(openReceiver("0".repeat(24)), /relay_not_ready/);
            assert.equal(existsSync(join(bin, "tried")), tried);
            assert.deepEqual(pings, ["1", "1", "1", "1"]);
            assert.equal(existsSync(join(bin, "stopped")), true);
        });
    });
}
