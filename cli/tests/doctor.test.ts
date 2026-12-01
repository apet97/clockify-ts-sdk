import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildClient } from "../src/client.js";
import type { Services } from "../src/commands/types.js";
import { loadConfig } from "../src/config.js";
import { main } from "../src/index.js";

const noStoredKeys: Services = {
    loadConfig,
    buildClient,
    credentials: () => ({
        name: "the test keychain",
        get: async () => undefined,
        set: async () => undefined,
        delete: async () => false,
    }),
};

let logged: string[];
let errored: string[];
let logSpy: ReturnType<typeof vi.spyOn>;
let errorSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
    logged = [];
    errored = [];
    logSpy = vi.spyOn(console, "log").mockImplementation((msg?: unknown) => {
        logged.push(String(msg ?? ""));
    });
    errorSpy = vi.spyOn(console, "error").mockImplementation((msg?: unknown) => {
        errored.push(String(msg ?? ""));
    });
    vi.stubEnv("CLOCKIFY_API_KEY", "");
    vi.stubEnv("CLOCKIFY_WORKSPACE_ID", "");
    vi.stubEnv("CLOCKIFY_BASE_URL", "");
});

afterEach(() => {
    logSpy.mockRestore();
    errorSpy.mockRestore();
    vi.unstubAllEnvs();
});

describe("CLI doctor", () => {
    it("prints a safe missing-config receipt without contacting Clockify", async () => {
        const code = await main(["node", "clk115", "--json", "doctor"]);

        expect(code).toBe(0);
        expect(errored).toEqual([]);
        const payload = JSON.parse(logged[logged.length - 1] ?? "{}") as {
            ok?: boolean;
            readiness?: string;
            checks?: { apiKey?: { status?: string }; workspaceId?: { status?: string } };
            next?: string[];
        };
        expect(payload.ok).toBe(false);
        expect(payload.readiness).toBe("configuration_incomplete");
        expect(payload.checks?.apiKey?.status).toBe("missing");
        expect(payload.checks?.workspaceId?.status).toBe("missing");
        expect(payload.next?.join("\n")).toMatch(/CLOCKIFY_API_KEY/);
    });

    it("renders each check as its own table row, not one stringified JSON cell", async () => {
        const code = await main(["node", "clk115", "doctor"]);

        expect(code).toBe(0);
        const out = logged.join("\n");
        expect(out).toMatch(/apiKey[\s\S]*Set CLOCKIFY_API_KEY/);
        expect(out).not.toContain('"checks":{');
    });

    it("picks the columns of the checks with --fields, and still prints the verdict", async () => {
        expect(await main(["node", "clk115", "--fields", "check,source", "doctor"])).toBe(0);
        const out = logged.join("\n");
        expect(out).toMatch(/check[^\n]*source/);
        expect(out).not.toContain("recovery");
        expect(out).toContain("configuration_incomplete");
    });

    it("prints one row for each check with --output csv, and no verdict", async () => {
        expect(await main(["node", "clk115", "--output", "csv", "--fields", "check,status", "doctor"])).toBe(0);
        expect(logged.slice(0, 3)).toEqual(["check,status", "node,supported", "apiKey,missing"]);
        expect(logged.join("\n")).not.toContain("configuration_incomplete");
    });

    it.each(["json", "ndjson"])("picks the parts of the receipt with --fields: %s", async (mode) => {
        expect(await main(["node", "clk115", "--output", mode, "--fields", "ok,checks.apiKey.status", "doctor"])).toBe(0);
        expect(JSON.parse(logged.join("\n"))).toEqual({ ok: false, "checks.apiKey.status": "missing" });
        expect(await main(["node", "clk115", "--output", mode, "--fields", "check", "doctor"])).toBe(2);
        expect(errored.join("\n")).toContain("Unknown --fields check. Provide any of: ok, readiness, checks, next.");
    });

    it("refuses a field that no check has", async () => {
        expect(await main(["node", "clk115", "--fields", "check,readiness", "doctor"])).toBe(2);
        expect(errored.join("\n")).toContain("Unknown --fields readiness. Provide any of: check, ok, status, source, value, recovery.");
    });

    describe("names the source of each setting", () => {
        const url = "http://127.0.0.1:1/api/v1";
        let home: string;

        beforeEach(() => {
            home = mkdtempSync(path.join(tmpdir(), "clk115-"));
            vi.stubEnv("CLOCKIFY_HOME", home);
        });

        afterEach(() => {
            rmSync(home, { recursive: true, force: true });
        });

        async function sources(rc: object, env: Record<string, string>, ...flags: string[]) {
            writeFileSync(path.join(home, ".clockifyrc.json"), JSON.stringify(rc));
            for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
            expect(await main(["node", "clk115", "--json", ...flags, "doctor"], noStoredKeys)).toBe(0);
            const { checks } = JSON.parse(logged.join("\n")) as { checks: Record<string, { source?: string }> };
            return ["workspaceId", "baseUrl", "region", "subdomain"].map((name) => checks[name]?.source);
        }

        it("from the rc file", async () => {
            expect(await sources({ workspaceId: "w", region: "eu", subdomain: "acme" }, {})).toEqual(["rc", "default", "rc", "rc"]);
            logged.length = 0;
            expect(await sources({ baseUrl: url }, {})).toEqual([undefined, "rc", "default", "default"]);
        });

        it("from the environment, before the rc file", async () => {
            const env = { CLOCKIFY_WORKSPACE_ID: "w", CLOCKIFY_REGION: "eu", CLOCKIFY_SUBDOMAIN: "acme" };
            expect(await sources({ workspaceId: "v", region: "us" }, env)).toEqual(["env", "default", "env", "env"]);
        });

        it("each on its own", async () => {
            expect(await sources({}, { CLOCKIFY_REGION: "eu" })).toEqual([undefined, "default", "env", "default"]);
            logged.length = 0;
            expect(await sources({ region: "eu" }, { CLOCKIFY_REGION: "" }, "--subdomain", "acme")).toEqual([undefined, "default", "rc", "flag"]);
        });

        it("from the flags, before the environment", async () => {
            const env = { CLOCKIFY_WORKSPACE_ID: "w", CLOCKIFY_REGION: "us", CLOCKIFY_SUBDOMAIN: "acme" };
            const flags = ["--workspace", "v", "--region", "eu", "--subdomain", "other"];
            expect(await sources({}, env, ...flags)).toEqual(["flag", "default", "flag", "flag"]);
            logged.length = 0;
            expect(await sources({}, { CLOCKIFY_REGION: "", CLOCKIFY_SUBDOMAIN: "", CLOCKIFY_BASE_URL: url }, "--base-url", url)).toEqual(
                ["env", "flag", "default", "default"],
            );
        });

        it("from the profile that a flag selects, which no variable changes", async () => {
            const rc = { profiles: { work: { workspaceId: "w", region: "eu", subdomain: "acme" } } };
            const env = { CLOCKIFY_WORKSPACE_ID: "v", CLOCKIFY_REGION: "us", CLOCKIFY_SUBDOMAIN: "other" };
            expect(await sources(rc, env, "--profile", "work")).toEqual(["rc", "default", "rc", "rc"]);
        });
    });

    it("redacts credentials and reports readiness when config is present", async () => {
        vi.stubEnv("CLOCKIFY_API_KEY", "super-secret-clockify-token");
        vi.stubEnv("CLOCKIFY_WORKSPACE_ID", "1234567890abcdef12345678");
        vi.stubEnv("CLOCKIFY_BASE_URL", "http://127.0.0.1:19091/api/v1");

        const code = await main(["node", "clk115", "--json", "doctor"]);

        expect(code).toBe(0);
        const raw = logged[logged.length - 1] ?? "{}";
        expect(raw).not.toContain("super-secret-clockify-token");
        const payload = JSON.parse(raw) as {
            ok?: boolean;
            readiness?: string;
            checks?: { apiKey?: { source?: string; value?: string }; baseUrl?: { status?: string } };
            next?: string[];
        };
        expect(payload.ok).toBe(true);
        expect(payload.readiness).toBe("ready_for_status");
        expect(payload.checks?.apiKey).toMatchObject({ source: "env", value: "configured (redacted)" });
        expect(payload.checks?.baseUrl?.status).toBe("override");
        expect(payload.next?.join("\n")).toMatch(/base-url/i);
    });

    it("is not ready when the base URL is outside the host allowlist", async () => {
        vi.stubEnv("CLOCKIFY_API_KEY", "super-secret-clockify-token");
        vi.stubEnv("CLOCKIFY_WORKSPACE_ID", "1234567890abcdef12345678");
        vi.stubEnv("CLOCKIFY_BASE_URL", "https://evil.example.com/api/v1");

        const code = await main(["node", "clk115", "--json", "doctor"]);

        const payload = JSON.parse(logged[logged.length - 1] ?? "{}") as {
            ok?: boolean;
            readiness?: string;
            checks?: { baseUrl?: { ok?: boolean; recovery?: string } };
        };
        expect(payload.checks?.baseUrl?.ok).toBe(false);
        expect(payload.checks?.baseUrl?.recovery).toMatch(/client will reject it/);
        expect(payload.readiness).toBe("configuration_incomplete");
        expect(payload.ok).toBe(false);
        expect(code).toBe(0);
    });

    it("reports region/subdomain source attribution and redacts the subdomain value", async () => {
        vi.stubEnv("CLOCKIFY_API_KEY", "super-secret-clockify-token");
        vi.stubEnv("CLOCKIFY_WORKSPACE_ID", "1234567890abcdef12345678");
        vi.stubEnv("CLOCKIFY_REGION", "eu");
        vi.stubEnv("CLOCKIFY_SUBDOMAIN", "acme-corporation-workspace");

        const code = await main(["node", "clk115", "--json", "doctor"]);

        expect(code).toBe(0);
        const raw = logged[logged.length - 1] ?? "{}";
        expect(raw).not.toContain("acme-corporation-workspace");
        const payload = JSON.parse(raw) as {
            ok?: boolean;
            checks?: {
                region?: { ok?: boolean; status?: string; source?: string; value?: string };
                subdomain?: { ok?: boolean; status?: string; source?: string };
            };
        };
        expect(payload.ok).toBe(true);
        expect(payload.checks?.region).toMatchObject({ ok: true, status: "override", source: "env", value: "eu" });
        expect(payload.checks?.subdomain).toMatchObject({ ok: true, status: "override", source: "env" });
    });

    it("reports an unrecognized region as not-ok with recovery guidance", async () => {
        vi.stubEnv("CLOCKIFY_API_KEY", "super-secret-clockify-token");
        vi.stubEnv("CLOCKIFY_WORKSPACE_ID", "1234567890abcdef12345678");
        vi.stubEnv("CLOCKIFY_REGION", "mars");

        const code = await main(["node", "clk115", "--json", "doctor"]);

        expect(code).toBe(0);
        const payload = JSON.parse(logged[logged.length - 1] ?? "{}") as {
            ok?: boolean;
            checks?: {
                region?: { ok?: boolean; recovery?: string };
                subdomain?: { ok?: boolean; recovery?: string };
            };
        };
        expect(payload.ok).toBe(false);
        expect(payload.checks?.region?.ok).toBe(false);
        expect(payload.checks?.region?.recovery).toMatch(/unrecognized/i);
        expect(payload.checks?.subdomain?.recovery).toBeUndefined();
    });

    it("attaches the routing failure to the subdomain check when a subdomain is set", async () => {
        vi.stubEnv("CLOCKIFY_API_KEY", "super-secret-clockify-token");
        vi.stubEnv("CLOCKIFY_WORKSPACE_ID", "1234567890abcdef12345678");
        vi.stubEnv("CLOCKIFY_REGION", "mars");
        vi.stubEnv("CLOCKIFY_SUBDOMAIN", "acme");

        const code = await main(["node", "clk115", "--json", "doctor"]);
        expect(code).toBe(0);
        const payload = JSON.parse(logged[logged.length - 1] ?? "{}") as {
            checks?: { subdomain?: { ok?: boolean; recovery?: string } };
        };
        expect(payload.checks?.subdomain?.ok).toBe(false);
        expect(payload.checks?.subdomain?.recovery).toMatch(/--subdomain requires --region/);
    });

    it("reports Node 22.12 as unsupported (engines.node is >=22.13.0)", async () => {
        vi.stubEnv("CLOCKIFY_API_KEY", "super-secret-clockify-token");
        vi.stubEnv("CLOCKIFY_WORKSPACE_ID", "1234567890abcdef12345678");
        const realVersions = process.versions;
        Object.defineProperty(process, "versions", {
            value: { ...realVersions, node: "22.12.0" },
            configurable: true,
        });
        try {
            const code = await main(["node", "clk115", "--json", "doctor"]);

            expect(code).toBe(0);
            const payload = JSON.parse(logged[logged.length - 1] ?? "{}") as {
                ok?: boolean;
                readiness?: string;
                checks?: { node?: { ok?: boolean; status?: string; recovery?: string } };
            };
            expect(payload.ok).toBe(false);
            expect(payload.readiness).toBe("runtime_unsupported");
            expect(payload.checks?.node).toMatchObject({ ok: false, status: "unsupported" });
            expect(payload.checks?.node?.recovery).toMatch(/22\.13/);
        } finally {
            Object.defineProperty(process, "versions", {
                value: realVersions,
                configurable: true,
            });
        }
    });

    it("reports Node 22.13 as supported", async () => {
        vi.stubEnv("CLOCKIFY_API_KEY", "super-secret-clockify-token");
        vi.stubEnv("CLOCKIFY_WORKSPACE_ID", "1234567890abcdef12345678");
        const realVersions = process.versions;
        Object.defineProperty(process, "versions", {
            value: { ...realVersions, node: "22.13.0" },
            configurable: true,
        });
        try {
            await main(["node", "clk115", "--json", "doctor"]);
            const payload = JSON.parse(logged[logged.length - 1] ?? "{}") as {
                readiness?: string;
                checks?: { node?: { ok?: boolean } };
            };
            expect(payload.checks?.node?.ok).toBe(true);
            expect(payload.readiness).toBe("ready_for_status");
        } finally {
            Object.defineProperty(process, "versions", {
                value: realVersions,
                configurable: true,
            });
        }
    });
});

it("reports conflicting base URL and region as incomplete", async () => {
    vi.stubEnv("CLOCKIFY_API_KEY", crypto.randomUUID());
    vi.stubEnv("CLOCKIFY_WORKSPACE_ID", crypto.randomUUID());
    vi.stubEnv("CLOCKIFY_BASE_URL", "http://127.0.0.1");
    expect(await main(["node", "clk115", "--json", "--region", "global", "doctor"])).toBe(0);
    expect(JSON.parse(logged.join(""))).toMatchObject({
        ok: false, readiness: "configuration_incomplete",
        checks: { region: { ok: false, recovery: expect.stringContaining("--base-url") } },
    });
});
