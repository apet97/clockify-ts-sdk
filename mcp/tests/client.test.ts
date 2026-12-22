import { readFileSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";


import {
    MissingCredentialsError,
    buildRoutingOptions,
    createCurrentUserIdMemo,
    loadContext,
    warnStartupDiagnostics,
    type LoadContextOptions,
} from "../src/client.js";
import { isDirectInvocation } from "../src/index.js";

describe("MCP package contract", () => {
    it("does not throw on missing env; defers to a setup_required context", () => {
        const ctx = loadContext({});
        expect(ctx.setupError).toBeInstanceOf(MissingCredentialsError);
        expect(ctx.setupError?.message).toMatch(/@apet97\/clockify115-mcp/);
        expect(ctx.setupError?.message).toMatch(/clockify115-mcp/);
        expect(() => ctx.client).toThrow(MissingCredentialsError);
        expect(() => ctx.workspaceId).toThrow(MissingCredentialsError);
    });

    it.each([
        ["CLOCKIFY_API_KEY", { CLOCKIFY_API_KEY: "   ", CLOCKIFY_WORKSPACE_ID: "ws" }],
        ["CLOCKIFY_WORKSPACE_ID", { CLOCKIFY_API_KEY: "k", CLOCKIFY_WORKSPACE_ID: "   " }],
        ["both", { CLOCKIFY_API_KEY: "   ", CLOCKIFY_WORKSPACE_ID: "\t\n " }],
    ])("treats a whitespace-only %s as absent instead of crashing at startup", (name, env) => {
        const ctx = loadContext(env);
        expect(ctx.setupError).toBeInstanceOf(MissingCredentialsError);
        if (name !== "both") expect(ctx.setupError?.message).toContain(name);
        expect(() => ctx.client).toThrow(MissingCredentialsError);
    });

    it("recognizes only the exact entry module, including an installed-bin symlink", () => {
        const entry = fileURLToPath(new URL("../src/index.ts", import.meta.url));
        const directory = mkdtempSync(path.join(tmpdir(), "clockify-mcp-bin-"));
        const installedBin = path.join(directory, "clockify115-mcp");
        symlinkSync(entry, installedBin);
        try {
            expect(isDirectInvocation(entry)).toBe(true);
            expect(isDirectInvocation(installedBin)).toBe(true);
            expect(isDirectInvocation("/tmp/index.js")).toBe(false);
            expect(isDirectInvocation(undefined)).toBe(false);
        } finally {
            rmSync(directory, { recursive: true, force: true });
        }
    });
});

describe("createCurrentUserIdMemo (single-flight current-user memo)", () => {
    function fakeClient(getCurrentUser: () => Promise<unknown>) {
        return { users: { getCurrentUser } } as never;
    }

    it("fetches the current user at most once and caches the id", async () => {
        let calls = 0;
        const memo = createCurrentUserIdMemo(
            fakeClient(async () => {
                calls += 1;
                return { id: "user-1" };
            }),
        );
        expect(await memo()).toBe("user-1");
        expect(await memo()).toBe("user-1");
        expect(await memo()).toBe("user-1");
        expect(calls).toBe(1);
    });

    it("dedupes concurrent callers onto a single in-flight fetch", async () => {
        let calls = 0;
        const memo = createCurrentUserIdMemo(
            fakeClient(async () => {
                calls += 1;
                await new Promise((r) => setTimeout(r, 5));
                return { id: "user-9" };
            }),
        );
        const [a, b, c] = await Promise.all([memo(), memo(), memo()]);
        expect([a, b, c]).toEqual(["user-9", "user-9", "user-9"]);
        expect(calls).toBe(1);
    });

    it("does not cache a failed fetch — the next call retries", async () => {
        let calls = 0;
        const memo = createCurrentUserIdMemo(
            fakeClient(async () => {
                calls += 1;
                if (calls === 1) throw new Error("boom");
                return { id: "user-2" };
            }),
        );
        await expect(memo()).rejects.toThrow(/boom/);
        expect(await memo()).toBe("user-2");
        expect(calls).toBe(2);
    });

    it("rejects an unresolved identity when the user has no id", async () => {
        const memo = createCurrentUserIdMemo(fakeClient(async () => ({})));
        await expect(memo()).rejects.toThrow(/current user ID/);
    });
});

describe("MCP base URL allowlist (H1)", () => {
    const goodEnv = { CLOCKIFY_API_KEY: "k", CLOCKIFY_WORKSPACE_ID: "ws" };

    it("rejects a malicious CLOCKIFY_BASE_URL pointing at an arbitrary host", () => {
        expect(() =>
            loadContext({ ...goodEnv, CLOCKIFY_BASE_URL: "https://evil.example.com/api/v1" }),
        ).toThrow(/not an allowlisted Clockify host/);
    });

    it("rejects an http:// CLOCKIFY_BASE_URL (must be HTTPS for non-loopback)", () => {
        expect(() =>
            loadContext({ ...goodEnv, CLOCKIFY_BASE_URL: "http://api.clockify.me/api/v1" }),
        ).toThrow(/https:\/\//);
    });

    it("accepts an unset CLOCKIFY_BASE_URL (default Clockify host)", () => {
        const ctx = loadContext({ ...goodEnv });
        expect(ctx.workspaceId).toBe("ws");
        expect(ctx.routingPosture).toEqual({
            mode: "default",
            subdomainConfigured: false,
        });
    });

    it("treats a blank CLOCKIFY_BASE_URL as unset (default Clockify host, no crash)", () => {
        const ctx = loadContext({ ...goodEnv, CLOCKIFY_BASE_URL: "" });
        expect(ctx.workspaceId).toBe("ws");
    });

    it("treats a whitespace-only CLOCKIFY_BASE_URL as unset (default Clockify host, no crash)", () => {
        const ctx = loadContext({ ...goodEnv, CLOCKIFY_BASE_URL: "   " });
        expect(ctx.workspaceId).toBe("ws");
    });

    it("allows a configured loopback test/mock CLOCKIFY_BASE_URL", () => {
        const ctx = loadContext({ ...goodEnv, CLOCKIFY_BASE_URL: "http://127.0.0.1:19091/api/v1" });
        expect(ctx.workspaceId).toBe("ws");
        expect(ctx.routingPosture).toEqual({
            mode: "base-url",
            host: "127.0.0.1",
            subdomainConfigured: false,
        });
    });

    it("removes the ambiguous insecure-host option name", () => {
        const options: LoadContextOptions = {
            // @ts-expect-error: removed in 1.0; use allowNonClockifyHttpsHost
            allowInsecureBaseUrl: true,
        };
        expect(options).toBeDefined();
    });

    it("allows an arbitrary host only when allowNonClockifyHttpsHost is opted in", () => {
        expect(() =>
            loadContext({ ...goodEnv, CLOCKIFY_BASE_URL: "https://my-proxy.example.com/api/v1" }),
        ).toThrow(/not an allowlisted Clockify host/);

        const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
        const ctx = loadContext(
            { ...goodEnv, CLOCKIFY_BASE_URL: "https://my-proxy.example.com/api/v1" },
            { allowNonClockifyHttpsHost: true },
        );
        expect(ctx.workspaceId).toBe("ws");
        expect(ctx.routingPosture).toEqual({
            mode: "base-url",
            host: "my-proxy.example.com",
            subdomainConfigured: false,
        });
        warnSpy.mockRestore();
    });
});

describe("MCP routing (ROUTE-002/P02-08)", () => {
    const goodEnv = { CLOCKIFY_API_KEY: "k", CLOCKIFY_WORKSPACE_ID: "ws" };

    it("builds a context for the default (no CLOCKIFY_REGION set)", () => {
        const ctx = loadContext({ ...goodEnv });
        expect(ctx.workspaceId).toBe("ws");
        expect(ctx.routingPosture).toEqual({
            mode: "default",
            subdomainConfigured: false,
        });
    });

    it("records a startup notice for a region that was not checked live, and stays silent for global and developer", () => {
        expect(loadContext({ ...goodEnv, CLOCKIFY_REGION: "eu" }).startupNotices).toEqual([
            expect.stringMatching(/documented "eu".* Only the global and developer profiles have been checked live;/),
        ]);
        expect(
            loadContext({ ...goodEnv, CLOCKIFY_REGION: "eu", CLOCKIFY_SUBDOMAIN: "acme" })
                .startupNotices?.[0],
        ).toContain("acme (eu)");
        expect(loadContext({ ...goodEnv, CLOCKIFY_REGION: "global" }).startupNotices).toBeUndefined();
        expect(loadContext({ ...goodEnv, CLOCKIFY_REGION: "developer" }).startupNotices).toBeUndefined();
        expect(loadContext({ ...goodEnv }).startupNotices).toBeUndefined();
    });

    it("writes every startup notice to stderr, never stdout", () => {
        const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
        const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
        try {
            warnStartupDiagnostics(loadContext({ ...goodEnv, CLOCKIFY_REGION: "uk" }));
            expect(stderr).toHaveBeenCalledWith(expect.stringContaining('documented "uk"'));
            expect(stdout).not.toHaveBeenCalled();
        } finally {
            stderr.mockRestore();
            stdout.mockRestore();
        }
    });


    it("words each CLOCKIFY_REGION/CLOCKIFY_SUBDOMAIN error exactly", () => {
        const failure = (region: string | undefined, subdomain: string | undefined): unknown => {
            try {
                buildRoutingOptions(region, subdomain);
            } catch (error) {
                return error;
            }
            return undefined;
        };
        const plain = (message: string) => expect.objectContaining({ constructor: Error, message });
        expect(failure(undefined, "acme")).toEqual(plain('CLOCKIFY_SUBDOMAIN requires CLOCKIFY_REGION to be one of eu, us, uk, au (got undefined).'));
        expect(failure("developer", "acme")).toEqual(plain('CLOCKIFY_SUBDOMAIN requires CLOCKIFY_REGION to be one of eu, us, uk, au (got "developer").'));
        expect(failure("mars", undefined)).toEqual(plain('Unrecognized CLOCKIFY_REGION "mars". Expected one of global, eu, us, uk, au, developer.'));
        expect(buildRoutingOptions("developer", undefined)).toEqual({ profile: "developer" });
        expect(buildRoutingOptions("uk", "acme")).toEqual({ profile: "subdomain", region: "uk", subdomain: "acme" });
        expect(buildRoutingOptions("global", undefined)).toEqual({ profile: "global" });
        expect(buildRoutingOptions(undefined, undefined)).toBeUndefined();
    });

    it("builds a context for an approved CLOCKIFY_REGION and routes to the regional host", async () => {
        const dispatch = vi.fn<typeof fetch>().mockImplementation(
            async () =>
                new Response("{}", {
                    status: 200,
                    headers: { "content-type": "application/json" },
                }),
        );
        const ctx = loadContext({ ...goodEnv, CLOCKIFY_REGION: "eu" }, { fetch: dispatch });
        expect(ctx.workspaceId).toBe("ws");
        expect(ctx.routingPosture).toEqual({
            mode: "region",
            region: "eu",
            subdomainConfigured: false,
        });
        await ctx.client.users.getCurrentUser();
        const [input, init] = dispatch.mock.calls[0] as Parameters<typeof fetch>;
        expect(new URL(new Request(input, init).url).host).toBe("euc1.clockify.me");
    });

    it("builds a context for CLOCKIFY_REGION + CLOCKIFY_SUBDOMAIN and keeps the regional regular host", async () => {
        const dispatch = vi.fn<typeof fetch>().mockImplementation(
            async () =>
                new Response("{}", {
                    status: 200,
                    headers: { "content-type": "application/json" },
                }),
        );
        const ctx = loadContext(
            { ...goodEnv, CLOCKIFY_REGION: "eu", CLOCKIFY_SUBDOMAIN: "acme" },
            { fetch: dispatch },
        );
        expect(ctx.workspaceId).toBe("ws");
        expect(ctx.routingPosture).toEqual({
            mode: "subdomain",
            region: "eu",
            subdomainConfigured: true,
        });
        await ctx.client.users.getCurrentUser();
        const [input, init] = dispatch.mock.calls[0] as Parameters<typeof fetch>;
        expect(new URL(new Request(input, init).url).host).toBe("euc1.clockify.me");
    });

    it("rejects an unrecognized CLOCKIFY_REGION", () => {
        expect(() => loadContext({ ...goodEnv, CLOCKIFY_REGION: "mars" })).toThrow(/unrecognized/i);
    });

    it("rejects CLOCKIFY_SUBDOMAIN without CLOCKIFY_REGION", () => {
        expect(() => loadContext({ ...goodEnv, CLOCKIFY_SUBDOMAIN: "acme" })).toThrow(
            /CLOCKIFY_REGION/,
        );
    });

    it("rejects a conflicting CLOCKIFY_REGION and CLOCKIFY_BASE_URL", () => {
        expect(() =>
            loadContext({
                ...goodEnv,
                CLOCKIFY_REGION: "eu",
                CLOCKIFY_BASE_URL: "https://api.clockify.me/api/v1",
            }),
        ).toThrow(/CLOCKIFY_REGION.*CLOCKIFY_BASE_URL|CLOCKIFY_BASE_URL.*CLOCKIFY_REGION/i);
    });

    it("has no rc-file-reading mechanism at all (process-env-only, no CLI-rc leakage)", () => {
        const source = readFileSync(new URL("../src/client.ts", import.meta.url), "utf8");
        expect(source).not.toMatch(/clockifyrc/i);
        expect(source).not.toMatch(/CLOCKIFY_HOME/);
        expect(source).not.toContain("readFileSync");
    });
});
