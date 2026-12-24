import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { main } from "../src/http-main.js";

const BASE_ENV: NodeJS.ProcessEnv = {
    CLOCKIFY_MCP_AUTH_MODE: "oauth",
    CLOCKIFY_MCP_PUBLIC_URL: "https://mcp.example/mcp",
    CLOCKIFY_MCP_OAUTH_ISSUER: "https://issuer.example/",
    CLOCKIFY_MCP_OAUTH_JWKS_URL: "https://issuer.example/jwks",
    CLOCKIFY_MCP_OAUTH_AUTHORIZATION_ENDPOINT: "https://issuer.example/authorize",
    CLOCKIFY_MCP_OAUTH_TOKEN_ENDPOINT: "https://issuer.example/token",
    CLOCKIFY_MCP_OAUTH_INTROSPECTION_URL: "https://issuer.example/introspect",
    CLOCKIFY_MCP_OAUTH_JWT_ALGORITHMS: "RS256",
    CLOCKIFY_MCP_OAUTH_CLIENT_ID: "clockify-mcp",
    CLOCKIFY_MCP_OAUTH_CLIENT_SECRET_FILE: "/not/read/oauth-secret",
    CLOCKIFY_MCP_KEYRING_FILE: "/not/read/keyring",
};

describe("remote HTTP binary configuration boundary", () => {
    let stdout: ReturnType<typeof vi.spyOn>;
    let stderr: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
        stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    });

    afterEach(() => {
        stdout.mockRestore();
        stderr.mockRestore();
    });

    it("prints help with no configuration or database access", async () => {
        await expect(main(["--help"], {})).resolves.toBe(0);
        expect(written(stdout)).toContain("clockify115-mcp-http");
        expect(written(stderr)).toBe("");
    });

    it("returns a deterministic usage exit for unknown options", async () => {
        await expect(main(["--unknown"], {})).resolves.toBe(2);
        expect(jsonLines(stderr)).toEqual([
            {
                event: "service_lifecycle",
                phase: "fatal",
                reason: "configuration",
                failure: "invalid_configuration",
                operatorAction: "The service takes only --help. Configure it through its environment.",
            },
        ]);
    });

    it.each(["CLOCKIFY_API_KEY", "CLOCKIFY_WORKSPACE_ID"])(
        "rejects a present %s before configuration or database access",
        async (name) => {
            await expect(main([], { ...BASE_ENV, [name]: "" })).resolves.toBe(1);
            expect(jsonLines(stderr)).toEqual([
                {
                    event: "service_lifecycle",
                    phase: "fatal",
                    reason: "configuration",
                    failure: "invalid_configuration",
                    operatorAction: `${name} must be absent when starting the multi-user HTTP service`,
                },
            ]);
        },
    );

    it.each([
        "http://issuer.example/authorize",
        "https://user:secret@issuer.example/authorize",
        "https://issuer.example/authorize?tenant=one",
        "https://issuer.example/authorize#fragment",
        "https://issuer.example/authorize/../authorize",
    ])("rejects a non-canonical authorization endpoint: %s", async (endpoint) => {
        await expect(
            main([], {
                ...BASE_ENV,
                CLOCKIFY_MCP_OAUTH_AUTHORIZATION_ENDPOINT: endpoint,
            }),
        ).resolves.toBe(1);
        expect(jsonLines(stderr).at(0)).toEqual({
            event: "service_lifecycle",
            phase: "starting",
        });
        expect(jsonLines(stderr)).toContainEqual({
            event: "service_lifecycle",
            phase: "fatal",
            reason: "configuration",
            failure: "invalid_configuration",
            operatorAction: "CLOCKIFY_MCP_OAUTH_AUTHORIZATION_ENDPOINT must be one canonical HTTPS URL without credentials, query, or fragment",
        });
        expect(written(stderr)).not.toContain(endpoint);
    });

    it.each([
        "http://issuer.example/token",
        "https://user:secret@issuer.example/token",
        "https://issuer.example/token?tenant=one",
        "https://issuer.example/token#fragment",
        "https://issuer.example/token/../token",
    ])("rejects a non-canonical token endpoint: %s", async (endpoint) => {
        await expect(
            main([], { ...BASE_ENV, CLOCKIFY_MCP_OAUTH_TOKEN_ENDPOINT: endpoint }),
        ).resolves.toBe(1);
        expect(jsonLines(stderr)).toContainEqual({
            event: "service_lifecycle",
            phase: "fatal",
            reason: "configuration",
            failure: "invalid_configuration",
            operatorAction: "CLOCKIFY_MCP_OAUTH_TOKEN_ENDPOINT must be one canonical HTTPS URL without credentials, query, or fragment",
        });
        expect(written(stderr)).not.toContain(endpoint);
    });

    it.each([
        ["CLOCKIFY_MCP_MIGRATION_MODE", "run", "CLOCKIFY_MCP_MIGRATION_MODE must be apply or verify"],
        ["CLOCKIFY_MCP_PORT", "70000", "CLOCKIFY_MCP_PORT must be between 1 and 65535"],
        ["CLOCKIFY_MCP_PUBLIC_URL", "mcp.example", "CLOCKIFY_MCP_PUBLIC_URL must be an absolute URL"],
        ["CLOCKIFY_MCP_KEYRING_FILE", "", "CLOCKIFY_MCP_KEYRING_FILE is required"],
        ["CLOCKIFY_MCP_CLOCKIFY_TIMEOUT_SECONDS", "0", "CLOCKIFY_MCP_CLOCKIFY_TIMEOUT_SECONDS must be between 1 and 600"],
        ["CLOCKIFY_MCP_CLOCKIFY_TIMEOUT_SECONDS", "601", "CLOCKIFY_MCP_CLOCKIFY_TIMEOUT_SECONDS must be between 1 and 600"],
        ["CLOCKIFY_MCP_CLOCKIFY_TIMEOUT_SECONDS", "1.5", "CLOCKIFY_MCP_CLOCKIFY_TIMEOUT_SECONDS must be between 1 and 600"],
        ["CLOCKIFY_MCP_MAX_CONCURRENT_REQUESTS", "0", "CLOCKIFY_MCP_MAX_CONCURRENT_REQUESTS must be between 1 and 10000"],
        ["CLOCKIFY_MCP_MAX_CONCURRENT_REQUESTS", "10001", "CLOCKIFY_MCP_MAX_CONCURRENT_REQUESTS must be between 1 and 10000"],
        ["CLOCKIFY_MCP_MAX_CONCURRENT_REQUESTS", "many", "CLOCKIFY_MCP_MAX_CONCURRENT_REQUESTS must be between 1 and 10000"],
        ["CLOCKIFY_MCP_TOOLS", "nope", "Invalid CLOCKIFY_MCP_TOOLS. Expected lean, full, lean,<group-or-category>, or full,group:api."],
        ["CLOCKIFY_MCP_TOOLS", "lean,time,,billing", "Invalid CLOCKIFY_MCP_TOOLS. Expected lean, full, lean,<group-or-category>, or full,group:api."],
        ["CLOCKIFY_MCP_READ_ONLY", "perhaps", "Invalid CLOCKIFY_MCP_READ_ONLY. Use true or false."],
        ["CLOCKIFY_MCP_UNATTENDED", "perhaps", "Invalid CLOCKIFY_MCP_UNATTENDED. Use true or false."],
    ])("rejects %s=%j before database access and names the setting, not the value", async (name, value, operatorAction) => {
        await expect(main([], { ...BASE_ENV, [name]: value })).resolves.toBe(1);
        // Exact lines: the value appears in none of them.
        expect(jsonLines(stderr)).toEqual([
            { event: "service_lifecycle", phase: "starting" },
            { event: "service_lifecycle", phase: "fatal", reason: "configuration", failure: "invalid_configuration", operatorAction },
            { event: "service_lifecycle", phase: "draining", reason: "configuration" },
            { event: "service_lifecycle", phase: "stopped", reason: "configuration" },
        ]);
    });

    it.each([
        ["CLOCKIFY_MCP_OAUTH_JWT_ALGORITHMS", "HS256", "oauth_initialization_failed"],
        ["CLOCKIFY_MCP_ORIGIN_ALLOWLIST", "chat.example", "invalid_configuration"],
    ])("names %s=%j after it has read the secret files", async (name, value, failure) => {
        const folder = await mkdtemp(join(tmpdir(), "clockify-mcp-setup-"));
        const keyring = join(folder, "keyring.json");
        const secret = join(folder, "secret");
        try {
            await writeFile(keyring, JSON.stringify({
                version: 1, activeKeyId: "one", keys: { one: Buffer.alloc(32, 7).toString("base64") },
            }), { mode: 0o600 });
            await writeFile(secret, "introspection-secret\n", { mode: 0o600 });
            await expect(main([], {
                ...BASE_ENV,
                CLOCKIFY_MCP_KEYRING_FILE: keyring,
                CLOCKIFY_MCP_OAUTH_CLIENT_SECRET_FILE: secret,
                [name]: value,
            })).resolves.toBe(1);
            expect(jsonLines(stderr)).toContainEqual({
                event: "service_lifecycle", phase: "fatal", reason: "configuration", failure,
                operatorAction: expect.stringContaining(name) as string,
            });
            expect(written(stderr)).not.toContain(value);
        } finally { await rm(folder, { recursive: true }); }
    });
});

function written(spy: { mock: { calls: readonly (readonly unknown[])[] } }): string {
    return spy.mock.calls.map((call) => String(call[0])).join("");
}

function jsonLines(spy: { mock: { calls: readonly (readonly unknown[])[] } }): unknown[] {
    return written(spy)
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as unknown);
}
