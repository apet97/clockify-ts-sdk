/**
 * SEP-2549 cache hints over the REAL spawned stdio entrypoint (src/index.ts),
 * speaking raw newline-delimited JSON-RPC so no client library can strip,
 * fill, or rewrite `ttlMs` / `cacheScope` before the assertion sees them.
 * The remote HTTP half lives in cache-hints.test.ts.
 *
 * The Reports App HTML read is covered there: it needs the built bundle,
 * and CI runs `npm test` before `npm run build`.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

const MCP_ENTRY = path.resolve(import.meta.dirname, "../src/index.ts");
const MCP_ROOT = path.resolve(import.meta.dirname, "..");
const MODERN = "2026-07-28";

interface RpcMessage {
    id?: number;
    result?: Record<string, unknown>;
    error?: { code: number; message: string };
}

interface RawStdio {
    request(method: string, params?: Record<string, unknown>): Promise<RpcMessage>;
    notify(method: string): void;
}

const children: ChildProcessWithoutNullStreams[] = [];

afterEach(() => {
    for (const child of children.splice(0)) child.kill();
});

function spawnRawStdio(version: string): RawStdio {
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
        if (value === undefined) continue;
        if (key === "CLOCKIFY_API_KEY" || key === "CLOCKIFY_WORKSPACE_ID") continue;
        env[key] = value;
    }
    const child = spawn(process.execPath, ["--import", "tsx", MCP_ENTRY], {
        cwd: MCP_ROOT,
        env,
        stdio: ["pipe", "pipe", "pipe"],
    });
    children.push(child);
    const pending = new Map<number, (message: RpcMessage) => void>();
    let buffered = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
        buffered += chunk;
        for (let end = buffered.indexOf("\n"); end >= 0; end = buffered.indexOf("\n")) {
            const line = buffered.slice(0, end);
            buffered = buffered.slice(end + 1);
            if (line.trim() === "") continue;
            const message = JSON.parse(line) as RpcMessage;
            if (message.id !== undefined) pending.get(message.id)?.(message);
        }
    });
    child.stderr.resume();
    const modern = version === MODERN;
    let nextId = 0;
    return {
        request(method, params = {}) {
            nextId += 1;
            const id = nextId;
            const body = modern
                ? {
                      ...params,
                      _meta: {
                          "io.modelcontextprotocol/protocolVersion": version,
                          "io.modelcontextprotocol/clientCapabilities": {},
                      },
                  }
                : params;
            return new Promise<RpcMessage>((resolve) => {
                pending.set(id, resolve);
                child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params: body })}\n`);
            });
        },
        notify(method) {
            child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method })}\n`);
        },
    };
}

function cacheFields(message: RpcMessage): { ttlMs: unknown; cacheScope: unknown } {
    expect(message.error).toBeUndefined();
    return { ttlMs: message.result?.ttlMs, cacheScope: message.result?.cacheScope };
}

describe("2026-07-28 cache hints over spawned stdio", () => {
    it("emits the configured hints for every cacheable result", async () => {
        const stdio = spawnRawStdio(MODERN);

        expect(cacheFields(await stdio.request("server/discover"))).toEqual({
            ttlMs: 300_000,
            cacheScope: "public",
        });
        expect(cacheFields(await stdio.request("tools/list"))).toEqual({
            ttlMs: 300_000,
            cacheScope: "private",
        });
        for (const method of ["prompts/list", "resources/list", "resources/templates/list"]) {
            expect(cacheFields(await stdio.request(method)), method).toEqual({
                ttlMs: 300_000,
                cacheScope: "public",
            });
        }
        for (const uri of [
            "clockify://guide/axioms",
            "clockify://guide/which-tool",
            "clockify://mcp/doctor",
        ]) {
            expect(cacheFields(await stdio.request("resources/read", { uri })), uri).toEqual({
                ttlMs: 300_000,
                cacheScope: "public",
            });
        }
    });

    it.each(["2025-06-18", "2025-11-25"])(
        "keeps %s session responses free of 2026 cache fields",
        async (version) => {
            const stdio = spawnRawStdio(version);
            const initialize = await stdio.request("initialize", {
                protocolVersion: version,
                capabilities: {},
                clientInfo: { name: "legacy-raw-stdio", version: "0.0.0" },
            });
            expect(initialize.result).toMatchObject({ protocolVersion: version });
            stdio.notify("notifications/initialized");

            for (const [method, params] of [
                ["tools/list", {}],
                ["prompts/list", {}],
                ["resources/list", {}],
                ["resources/templates/list", {}],
                ["resources/read", { uri: "clockify://guide/axioms" }],
            ] as const) {
                const reply = await stdio.request(method, params);
                expect(reply.error, method).toBeUndefined();
                for (const field of ["ttlMs", "cacheScope", "resultType"]) {
                    expect(reply.result, `${method} ${field}`).not.toHaveProperty(field);
                }
            }
        },
    );
});
