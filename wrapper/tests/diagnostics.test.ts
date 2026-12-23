import { describe, expect, it } from "vitest";

import { createClockifyClient } from "../create-client.js";
import { clockifyDiagnostics } from "../diagnostics.js";

describe("clockifyDiagnostics", () => {
    it("reports missing auth without contacting Clockify", () => {
        const result = clockifyDiagnostics({ env: {}, nodeVersion: "22.13.0" });

        expect(result.ok).toBe(false);
        expect(result.readiness).toBe("configuration_incomplete");
        expect(result.checks.auth).toMatchObject({ ok: false, status: "missing" });
        expect(result.next.join("\n")).toContain("CLOCKIFY_API_KEY");
    });

    it("redacts env credentials and masks workspace IDs", () => {
        const result = clockifyDiagnostics({
            env: {
                CLOCKIFY_API_KEY: "super-secret-token",
                CLOCKIFY_WORKSPACE_ID: "1234567890abcdef12345678",
            },
            nodeVersion: "22.13.0",
        });

        expect(result.ok).toBe(true);
        expect(result.readiness).toBe("ready_for_health");
        expect(JSON.stringify(result)).not.toContain("super-secret-token");
        expect(result.checks.auth).toMatchObject({
            source: "env",
            value: "CLOCKIFY_API_KEY configured (redacted)",
        });
        expect(result.checks.workspaceId).toMatchObject({ source: "env", value: "1234...5678" });
        expect(result.checks.baseUrl).toMatchObject({ source: "default", status: "default" });
        expect(result.next).toContain("Create the client with createClockifyClient().");
    });

    it("tracks explicit workspace and base URL sources", () => {
        const result = clockifyDiagnostics({
            apiKey: "api",
            workspaceId: "1234567890abcdef12345678",
            baseUrl: "http://127.0.0.1:19091/api/v1",
            env: {
                CLOCKIFY_WORKSPACE_ID: "env-workspace-should-not-win",
                CLOCKIFY_BASE_URL: "http://env.example/api/v1",
            },
            nodeVersion: "22.13.0",
        });

        expect(result.ok).toBe(true);
        expect(result.checks.workspaceId).toMatchObject({
            source: "explicit",
            value: "1234...5678",
        });
        expect(result.checks.baseUrl).toMatchObject({
            source: "explicit",
            status: "override",
            value: "http://127.0.0.1:19091/api/v1",
        });
    });

    it("tracks environment base URL overrides separately from defaults", () => {
        const result = clockifyDiagnostics({
            apiKey: "api",
            env: { CLOCKIFY_BASE_URL: "http://127.0.0.1:45881/api/v1" },
            nodeVersion: "22.13.0",
        });

        expect(result.ok).toBe(true);
        expect(result.checks.baseUrl).toMatchObject({
            source: "env",
            status: "override",
            value: "http://127.0.0.1:45881/api/v1",
        });
    });

    it("reports explicit auth conflicts before createClockifyClient throws", () => {
        const result = clockifyDiagnostics({
            apiKey: "api",
            addonToken: "addon",
            env: {},
            nodeVersion: "22.13.0",
        });

        expect(result.ok).toBe(false);
        expect(result.readiness).toBe("configuration_conflict");
        expect(result.checks.auth).toMatchObject({ status: "conflict", source: "explicit" });
        expect(result.next).toContain("Keep exactly one auth scheme: apiKey or addonToken.");
    });

    it("warns when both auth env vars are set because api key wins", () => {
        const result = clockifyDiagnostics({
            env: {
                CLOCKIFY_API_KEY: "api-token",
                CLOCKIFY_ADDON_TOKEN: "addon-token",
            },
            nodeVersion: "22.13.0",
        });

        expect(result.ok).toBe(true);
        expect(result.warnings.join("\n")).toContain(
            "createClockifyClient prefers CLOCKIFY_API_KEY",
        );
        expect(JSON.stringify(result)).not.toContain("addon-token");
    });

    it("marks old Node versions unsupported", () => {
        const result = clockifyDiagnostics({ apiKey: "api", env: {}, nodeVersion: "18.20.0" });

        expect(result.ok).toBe(false);
        expect(result.readiness).toBe("runtime_unsupported");
        expect(result.checks.runtime.recovery).toMatch(/Node\.js 22\.13/);
    });
    it("reports an allowlisted Clockify base URL override as allowed", () => {
        const result = clockifyDiagnostics({
            apiKey: "api",
            baseUrl: "https://api.clockify.me/api/v1",
            env: {},
            nodeVersion: "22.13.0",
        });

        expect(result.ok).toBe(true);
        expect(result.checks.baseUrl).toMatchObject({ status: "override", allowlist: "allowed" });
    });

    it("rejects and redacts credentials embedded in a base URL override", () => {
        const username = "userinfo-username-marker";
        const password = "userinfo-password-marker";
        const result = clockifyDiagnostics({
            apiKey: "api",
            baseUrl: `https://${username}:${password}@api.clockify.me/api/v1`,
            env: {},
            nodeVersion: "22.13.0",
        });

        expect(result.checks.baseUrl).toMatchObject({
            status: "override",
            allowlist: "rejected",
            value: "configured (embedded credentials redacted)",
        });
        expect(JSON.stringify(result)).not.toContain(username);
        expect(JSON.stringify(result)).not.toContain(password);
        expect(result.checks.baseUrl.recovery).not.toContain("allowNonClockifyHttpsHost");
        expect(result.warnings.join("\n")).not.toContain("allowNonClockifyHttpsHost");
    });

    it("hides a malformed base URL from diagnostic values and recovery", () => {
        const marker = "malformed-base-url-secret-marker";
        const result = clockifyDiagnostics({
            apiKey: "api",
            baseUrl: `https://[${marker}`,
            env: {},
            nodeVersion: "22.13.0",
        });

        expect(result.checks.baseUrl).toMatchObject({
            status: "override",
            allowlist: "rejected",
            value: "configured (invalid base URL hidden)",
        });
        expect(JSON.stringify(result)).not.toContain(marker);
    });

    it.each(["?token=query-secret-marker", "#query-secret-marker", "?"])("flags a base URL that ends in %s, which createClockifyClient refuses", (tail) => {
        for (const url of [`https://api.clockify.me/api/v1${tail}`, `http://127.0.0.1:4010/api/v1${tail}`]) {
            expect(() => createClockifyClient({ apiKey: "api", baseUrl: url })).toThrow(/query string or fragment/);
            const result = clockifyDiagnostics({ apiKey: "api", baseUrl: url, env: {}, nodeVersion: "22.13.0" });
            expect(result.checks.baseUrl).toMatchObject({ status: "override", allowlist: "rejected" });
            expect(result.checks.baseUrl.recovery).toMatch(/query string or fragment/);
            expect(result.warnings.join("\n")).toMatch(/base URL is rejected by SDK validation/);
            expect(JSON.stringify(result)).not.toContain("query-secret-marker");
        }
    });

    it("flags a non-Clockify base URL override as rejected with recovery guidance", () => {
        const result = clockifyDiagnostics({
            apiKey: "api",
            baseUrl: "https://evil.example.com/api/v1",
            env: {},
            nodeVersion: "22.13.0",
        });

        expect(result.ok).toBe(true);
        expect(result.checks.baseUrl).toMatchObject({
            status: "override",
            allowlist: "rejected",
            value: "https://evil.example.com/api/v1",
        });
        expect(result.checks.baseUrl.recovery).toContain("not an allowlisted Clockify host");
        expect(result.warnings.join("\n")).toContain("rejected by SDK validation");
    });
});

describe("clockifyDiagnostics base URL query redaction (security-deep-audit)", () => {
    it("never echoes a base URL query string or fragment", () => {
        const result = clockifyDiagnostics({
            apiKey: "api",
            baseUrl: "https://api.clockify.me/api/v1?api_key=QSECRET#frag-SECRET",
            env: {},
            nodeVersion: "22.13.0",
        });
        expect(result.checks.baseUrl).toMatchObject({
            status: "override",
            value: "https://api.clockify.me/api/v1 (query and fragment redacted)",
        });
        expect(JSON.stringify(result)).not.toContain("SECRET");
    });
});

it.each([
    [{}, "default"],
    [{ environment: "http://localhost/mock" }, "environment"],
    [{ environment: "http://localhost/mock", baseUrl: "https://api.clockify.me/api/v1" }, "baseUrl"],
    [{ routing: { profile: "eu", acknowledgeUnconfirmedRegion: true } }, "routing"],
] as const)("reports the effective regular route for %o", async (options, source) => {
    const result = clockifyDiagnostics({ env: { CLOCKIFY_BASE_URL: "http://localhost/mock" }, ...options });
    let destination: string | undefined;
    const client = createClockifyClient({ ...options, apiKey: crypto.randomUUID(), fetch: async (input) => {
        destination = new Request(input).url;
        return Response.json({});
    } });
    await client.users.getCurrentUser();
    expect(result.checks.effectiveRegularRoute).toEqual({ source, value: destination?.replace(/\/user$/, "") });
});

describe("clockifyDiagnostics on routing the client would reject", () => {
    const MARK = "not.a.label";
    const credentials = () => ({ env: {}, apiKey: crypto.randomUUID(), workspaceId: crypto.randomUUID() });

    it.each([
        ["a bad subdomain label", { routing: { profile: "subdomain", region: "eu", subdomain: MARK, acknowledgeUnconfirmedRegion: true } }, /subdomain label/i],
        ["a custom profile without its opt-in", { routing: { profile: "custom", services: { regular: "https://proxy.example/api/v1" } } }, /routing profile/i],
        ["an unknown profile", { routing: { profile: MARK, acknowledgeUnconfirmedRegion: true } }, /routing profile/i],
        ["a null profile", { routing: null }, /routing profile/i],
        ["routing together with a base URL", { routing: { profile: "global" }, baseUrl: "https://api.clockify.me/api/v1" }, /not both/i],
    ])("names the repair for %s without echoing the value", (_label, options, repair) => {
        const input = { ...credentials(), ...options } as unknown as NonNullable<Parameters<typeof clockifyDiagnostics>[0]>;
        expect(() => createClockifyClient(input as unknown as Parameters<typeof createClockifyClient>[0])).toThrow();

        const report = clockifyDiagnostics(input);

        expect(report.ok).toBe(true);
        expect(report.readiness).toBe("configuration_incomplete");
        expect(report.checks.effectiveRegularRoute).toEqual({ source: "unavailable", recovery: expect.stringMatching(repair) });
        expect(report.next.at(-1)).toMatch(repair);
        expect(report.next.join(" ")).not.toMatch(/create the client|client\.health/i);
        expect(report.warnings.at(-1)).toMatch(repair);
        expect(JSON.stringify(report)).not.toContain(MARK);
    });

    it("keeps a missing credential as the first step", () => {
        const report = clockifyDiagnostics({ env: {}, workspaceId: "w", routing: { profile: "mars" } } as unknown as Parameters<typeof clockifyDiagnostics>[0]);

        expect(report.readiness).toBe("configuration_incomplete");
        expect(report.next).toHaveLength(2);
        expect(report.next[0]).toMatch(/CLOCKIFY_API_KEY/);
        expect(report.next[1]).toMatch(/routing profile/i);
    });

    it("stays ready when the route resolves", () => {
        const report = clockifyDiagnostics({ ...credentials(), routing: { profile: "eu", acknowledgeUnconfirmedRegion: true } });

        expect(report.readiness).toBe("ready_for_health");
        expect(report.warnings).toEqual([]);
        expect(report.next).toEqual([expect.stringMatching(/^Create the client/), expect.stringMatching(/client\.health/)]);
    });
});
