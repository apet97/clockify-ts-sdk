import { randomBytes, randomInt } from "node:crypto";
import { Server } from "node:net";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { main } from "../src/http-main.js";
import { createClockifyMcpHttpHandler } from "../src/http.js";
import { ConfirmationTokenStore } from "../src/orchestration/confirmation.js";

const secret = () => randomBytes(32).toString("hex");
const workspace = () => randomBytes(12).toString("hex");

describe("API-key deployment", () => {
    beforeEach(() => vi.stubGlobal("fetch", vi.fn(async () => Response.json({}))));
    afterEach(() => vi.unstubAllGlobals());

    it.each([
        "CLOCKIFY_MCP_PUBLIC_URL",
        "CLOCKIFY_MCP_DATABASE_URL_FILE",
        "CLOCKIFY_MCP_OAUTH_ISSUER",
        "CLOCKIFY_MCP_KEYRING_FILE",
        "CLOCKIFY_MCP_MIGRATION_MODE",
    ])("refuses even an empty %s with migration instructions", async (name) => {
        const log = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
        try {
            for (const mode of [{}, { CLOCKIFY_MCP_AUTH_MODE: "api-key" }]) {
                expect(await main([], { ...mode, [name]: "" })).toBe(1);
                const message = log.mock.calls.flat().join("");
                expect(message).toContain(name);
                expect(message).toMatch(/remove/i);
                expect(message).toContain("CLOCKIFY_MCP_AUTH_MODE=oauth");
                log.mockClear();
            }
        } finally {
            log.mockRestore();
        }
    });

    it.each(["CLOCKIFY_REGION", "CLOCKIFY_SUBDOMAIN", "CLOCKIFY_BASE_URL"])(
        "names the stdio-only %s at API-key startup without logging its value", async name => {
            const log = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
            const value = secret();
            const listen = vi.spyOn(Server.prototype, "listen").mockImplementation(() => {
                throw new Error("unexpected attempt to open the HTTP listener");
            });
            try {
                for (const setting of ["", value]) {
                    expect(await main([], { [name]: setting })).toBe(1);
                    const message = log.mock.calls.flat().join("");
                    expect(message).toContain(name);
                    expect(message.includes(value)).toBe(false);
                    expect(listen).not.toHaveBeenCalled();
                    log.mockClear();
                }
            } finally { listen.mockRestore(); log.mockRestore(); }
        },
    );

    it("names CLOCKIFY_MCP_BIND_HOST, not PostgreSQL, when the name to listen on is unknown", async () => {
        const log = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
        const listen = vi.spyOn(Server.prototype, "listen").mockImplementation(function (this: Server) {
            queueMicrotask(() => this.emit("error", Object.assign(new Error("getaddrinfo"), { code: "ENOTFOUND" })));
            return this;
        });
        try {
            expect(await main([], { CLOCKIFY_MCP_BIND_HOST: "mcp.invalid", CLOCKIFY_MCP_HOST_ALLOWLIST: "mcp.example" })).toBe(1);
            const message = log.mock.calls.flat().join("");
            expect(message).toContain('"failure":"listener_initialization_failed","operatorAction":"The name in CLOCKIFY_MCP_BIND_HOST is unknown.');
            expect(message).not.toContain("PostgreSQL");
        } finally { listen.mockRestore(); log.mockRestore(); }
    });

    it.each([
        ["CLOCKIFY_MCP_ORIGIN_ALLOWLIST", "claude.ai"],
        ["CLOCKIFY_MCP_ORIGIN_ALLOWLIST", "https://claude.ai/"],
        ["CLOCKIFY_MCP_ORIGIN_ALLOWLIST", ","],
        ["CLOCKIFY_MCP_HOST_ALLOWLIST", "https://mcp.example"],
    ])("names %s when its value is %j", async (name, value) => {
        const log = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
        try {
            expect(await main([], { [name]: value })).toBe(1);
            const fatal = log.mock.calls.flat().join("").split("\n").find(line => line.includes('"fatal"'))!;
            expect(JSON.parse(fatal)).toMatchObject({
                reason: "configuration", failure: "invalid_configuration", operatorAction: expect.stringContaining(name) as string,
            });
        } finally { log.mockRestore(); }
    });

    it("reports all conflicting variable names without their values", async () => {
        const value = secret();
        const log = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
        try {
            expect(await main([], { CLOCKIFY_MCP_KEYRING_FILE: value, CLOCKIFY_MCP_OAUTH_ISSUER: value })).toBe(1);
            const message = log.mock.calls.flat().join("");
            expect(message).toContain("Remove CLOCKIFY_MCP_KEYRING_FILE, CLOCKIFY_MCP_OAUTH_ISSUER or set CLOCKIFY_MCP_AUTH_MODE=oauth");
            expect(message).not.toContain(value);
        } finally { log.mockRestore(); }
    });

    it("validates credential and workspace before dispatch and omits OAuth metadata", async () => {
        const pin = workspace();
        const key = secret();
        const logs: unknown[] = [];
        const service = createClockifyMcpHttpHandler({
            mode: "api-key",
            workspaceId: pin,
            hostAllowlist: ["localhost"],
            logger: (entry) => {
                logs.push(entry);
            },
        });
        service.setReady(true);
        const post = (headers: Record<string, string>, query = "") =>
            service.fetch(
                new Request("http://localhost/mcp" + query, {
                    method: "POST",
                    headers: { host: "localhost", "x-request-id": key, ...headers },
                }),
            );
        try {
            for (const headers of [
                {},
                { authorization: "Basic " + key },
                { "x-api-key": "bad key" },
                { "x-api-key": "a".repeat(513) },
            ] as Record<string, string>[]) {
                const res = await post(headers);
                expect(res.status).toBe(401);
                expect(res.headers.get("www-authenticate")).toBe('Bearer realm="clockify-mcp"');
            }
            const missing = await post({ "x-api-key": key });
            expect(missing.status).toBe(400);
            expect(await missing.text()).toContain("X-Clockify-Workspace-Id");
            expect((await post({ "x-api-key": key }, "?workspace_id=no")).status).toBe(400);
            expect((await post({ "x-api-key": key }, "?workspace_id=" + workspace())).status).toBe(403);
            expect(
                (
                    await post(
                        { "x-api-key": key, "x-clockify-workspace-id": workspace() },
                        "?workspace_id=" + pin,
                    )
                ).status,
            ).toBe(400);
            expect((await post({ authorization: "Bearer " + secret(), "x-api-key": key })).status).toBe(
                400,
            );
            expect(
                (
                    await post(
                        { authorization: "Bearer " + key, "x-api-key": key },
                        "?workspace_id=" + pin,
                    )
                ).status,
            ).toBe(415);
            for (const suffix of [
                "oauth-protected-resource",
                "oauth-protected-resource/mcp",
                "oauth-authorization-server",
            ]) {
                expect(
                    (
                        await service.fetch(
                            new Request("http://localhost/.well-known/" + suffix, {
                                headers: { host: "localhost" },
                            }),
                        )
                    ).status,
                ).toBe(404);
            }
            expect(JSON.stringify(logs)).not.toContain(key);
        } finally {
            await service.close();
        }
    });

    it("never emits malformed JSON when the credential also appears as a numeric RPC id", async () => {
        const id = 1_000_000_000_000_000 + randomInt(1_000_000);
        const service = createClockifyMcpHttpHandler({ mode: "api-key", hostAllowlist: ["localhost"], logger() {} });
        try {
            service.setReady(true);
            const result = await service.fetch(new Request("http://localhost/mcp", {
                method: "POST",
                headers: { host: "localhost", "x-api-key": String(id), "x-clockify-workspace-id": workspace(),
                    "content-type": "application/json", accept: "application/json, text/event-stream",
                    "mcp-protocol-version": "2026-07-28", "mcp-method": "server/discover" },
                body: JSON.stringify({ jsonrpc: "2.0", id, method: "server/discover", params: {
                    _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} },
                } }),
            }));
            const raw = await result.text();
            expect(raw).not.toContain(String(id));
            expect(JSON.parse(raw)).toMatchObject({ jsonrpc: "2.0" });
        } finally {
            await service.close();
        }
    });

    it("sweeps while ready and stops sweeping on drain", async () => {
        vi.useFakeTimers();
        const sweep = vi.spyOn(ConfirmationTokenStore.prototype, "pruneExpired");
        const service = createClockifyMcpHttpHandler({ mode: "api-key", hostAllowlist: ["localhost"] });
        try {
            service.setReady(true);
            vi.advanceTimersByTime(60_000);
            expect(sweep).toHaveBeenCalledTimes(1);
            service.setReady(false);
            vi.advanceTimersByTime(60_000);
            expect(sweep).toHaveBeenCalledTimes(1);
            service.setReady(true);
            vi.advanceTimersByTime(60_000);
            expect(sweep).toHaveBeenCalledTimes(2);
        } finally {
            await service.close();
            sweep.mockRestore();
            vi.useRealTimers();
        }
    });

    it("preserves a small preview when sixteen single-preview byte-quota holders retry", async () => {
        const pool = new ConfirmationTokenStore({ maxTotalBytes: 16 * 16, bindingBytes: 16 });
        const scope = { toolName: "delete", workspaceId: workspace(), risk: "destructive" as const, businessArgs: {} };
        const heavy = Array.from({ length: 16 }, () => pool.forBinding(secret()));
        const light = pool.forBinding(secret());
        const full = "x".repeat(14);
        for (const caller of heavy) await caller.issue(scope, full);
        const preview = await light.issue(scope, 1);
        for (const caller of heavy) {
            await caller.issue(scope, full).catch((error: unknown) => expect(String(error)).toContain("capacity"));
        }
        await expect(light.consume(preview.confirmToken, scope)).resolves.toBe(1);
    });

    it("partitions tokens, enforces binding/global quotas and reclaims expired capacity", async () => {
        const pool = new ConfirmationTokenStore({
            maxEntries: 3,
            maxTotalBytes: 16,
            bindingEntries: 2,
            bindingBytes: 10,
            now: () => now,
        });
        let now = 100;
        const a = pool.forBinding(secret());
        const b = pool.forBinding(secret());
        const scope = {
            toolName: "delete",
            workspaceId: workspace(),
            risk: "destructive" as const,
            businessArgs: {},
        };
        const first = await a.issue(scope, "hello");
        await expect(a.issue(scope, "hi")).rejects.toThrow(/capacity/);
        const second = await a.issue(scope, 1);
        await expect(a.issue(scope, 2)).rejects.toThrow(/capacity/);
        await expect(b.consume(first.confirmToken, scope)).rejects.toMatchObject({ confirmation: "unavailable", hint: expect.stringMatching(/read back/i) });
        const lighter = await b.issue(scope, "1234567");
        await expect(b.issue(scope, "hi")).rejects.toThrow(/capacity/);
        await expect(b.consume(second.confirmToken, scope)).rejects.toMatchObject({ confirmation: "unavailable", hint: expect.stringMatching(/read back/i) });
        await expect(a.consume(first.confirmToken, scope)).rejects.toThrow(/not issued.*expired/);
        expect(await b.consume(lighter.confirmToken, scope)).toBe("1234567");
        await expect(b.consume(lighter.confirmToken, scope)).rejects.toThrow(/already used/);
        now += 300_000;
        await expect(a.consume(second.confirmToken, scope)).rejects.toThrow(/expired/);
        await expect(b.issue(scope, "123456")).resolves.toHaveProperty("confirmToken");
    });
});
