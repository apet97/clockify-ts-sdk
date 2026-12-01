import type * as fs from "node:fs";
import { lstatSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
    loadConfig,
    loadProfiles,
    loginConfig,
    missingApiKey,
    requireProfileName,
    requireWorkspaceId,
    saveProfiles,
} from "../src/config.js";

vi.mock("node:fs", async (importOriginal) => {
    const original = await importOriginal<typeof fs>();
    return { ...original, renameSync: vi.fn(original.renameSync) };
});

let home: string;

beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "clk115-test-"));
});

afterEach(() => {
    rmSync(home, { recursive: true, force: true });
});

function envWithHome(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
    return { ...extra, CLOCKIFY_HOME: home };
}

describe("loadConfig", () => {
    it("returns empty config when no source provides values", () => {
        const config = loadConfig({}, envWithHome());
        expect(config).toEqual({});
    });

    it("reads env vars", () => {
        const config = loadConfig(
            {},
            envWithHome({
                CLOCKIFY_API_KEY: "env-key",
                CLOCKIFY_WORKSPACE_ID: "env-ws",
                CLOCKIFY_BASE_URL: "https://clockify.test/api/v1",
            }),
        );
        expect(config).toEqual({
            apiKey: "env-key",
            workspaceId: "env-ws",
            baseUrl: "https://clockify.test/api/v1",
        });
    });

    it("reads non-secret values from ~/.clockifyrc.json", () => {
        writeFileSync(
            join(home, "clockifyrc.json"),
            JSON.stringify({ workspaceId: "rc-ws", baseUrl: "https://rc.test" }),
        );
        const config = loadConfig({}, envWithHome());
        expect(config).toEqual({ workspaceId: "rc-ws", baseUrl: "https://rc.test" });
    });

    it("env vars beat rc file", () => {
        writeFileSync(join(home, "clockifyrc.json"), JSON.stringify({ baseUrl: "https://rc.test" }));
        const config = loadConfig(
            {},
            envWithHome({ CLOCKIFY_API_KEY: "env-key", CLOCKIFY_BASE_URL: "https://env.test" }),
        );
        expect(config.apiKey).toBe("env-key");
        expect(config.baseUrl).toBe("https://env.test");
    });

    it("does not source credentials from the rc file when the env var is blank", () => {
        writeFileSync(join(home, "clockifyrc.json"), JSON.stringify({ workspaceId: "rc-ws" }));
        const config = loadConfig({}, envWithHome({ CLOCKIFY_API_KEY: "", CLOCKIFY_WORKSPACE_ID: "   " }));
        expect(config.apiKey).toBeUndefined();
        expect(config.workspaceId).toBe("rc-ws");
    });

    it("non-secret flags beat env vars", () => {
        const config = loadConfig(
            { baseUrl: "https://flag.test" },
            envWithHome({ CLOCKIFY_API_KEY: "env-key", CLOCKIFY_BASE_URL: "https://env.test" }),
        );
        expect(config.apiKey).toBe("env-key");
        expect(config.baseUrl).toBe("https://flag.test");
    });

    it("reads region/subdomain env vars", () => {
        const config = loadConfig(
            {},
            envWithHome({ CLOCKIFY_REGION: "eu", CLOCKIFY_SUBDOMAIN: "acme" }),
        );
        expect(config).toMatchObject({ region: "eu", subdomain: "acme" });
    });

    it("reads region/subdomain from ~/.clockifyrc.json", () => {
        writeFileSync(
            join(home, "clockifyrc.json"),
            JSON.stringify({ region: "eu", subdomain: "acme" }),
        );
        const config = loadConfig({}, envWithHome());
        expect(config).toMatchObject({ region: "eu", subdomain: "acme" });
    });

    it("warns with the nearest known key and ignores unknown rc-file keys", () => {
        writeFileSync(
            join(home, "clockifyrc.json"),
            JSON.stringify({
                workspaceId: "rc-ws",
                baseUrl: "https://rc.test",
                region: "eu",
                subdomain: "acme",
                workspceId: "ignored",
                baseURL: "ignored",
                reigon: "ignored",
                subdoman: "ignored",
            }),
        );
        const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
        const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
        try {
            expect(loadConfig({}, envWithHome())).toEqual({
                workspaceId: "rc-ws",
                baseUrl: "https://rc.test",
                region: "eu",
                subdomain: "acme",
            });
            expect(stderr).toHaveBeenNthCalledWith(
                1,
                'WARN clk115: ignoring unknown rc-file key "workspceId". Did you mean "workspaceId"?\n',
            );
            expect(stderr).toHaveBeenNthCalledWith(
                2,
                'WARN clk115: ignoring unknown rc-file key "baseURL". Did you mean "baseUrl"?\n',
            );
            expect(stderr).toHaveBeenNthCalledWith(
                3,
                'WARN clk115: ignoring unknown rc-file key "reigon". Did you mean "region"?\n',
            );
            expect(stderr).toHaveBeenNthCalledWith(
                4,
                'WARN clk115: ignoring unknown rc-file key "subdoman". Did you mean "subdomain"?\n',
            );
            expect(stderr).toHaveBeenCalledTimes(4);
            expect(stdout).not.toHaveBeenCalled();
        } finally {
            stderr.mockRestore();
            stdout.mockRestore();
        }
    });

    it("region/subdomain flags beat env vars beat rc file (flags > env > rc)", () => {
        writeFileSync(join(home, "clockifyrc.json"), JSON.stringify({ region: "us" }));
        const config = loadConfig(
            { region: "eu" },
            envWithHome({ CLOCKIFY_REGION: "uk" }),
        );
        expect(config.region).toBe("eu");
    });

    it.each([
        ["--region", { region: "us" }, {}, { region: "us" }],
        ["--base-url", { baseUrl: "http://localhost:1" }, {}, { baseUrl: "http://localhost:1" }],
        ["CLOCKIFY_REGION", {}, { CLOCKIFY_REGION: "global" }, { region: "global" }],
        ["CLOCKIFY_BASE_URL", {}, { CLOCKIFY_BASE_URL: "http://localhost:1" }, { baseUrl: "http://localhost:1" }],
        ["a flag and a variable, which stay in conflict", { region: "us" }, { CLOCKIFY_BASE_URL: "http://localhost:1" }, { region: "us", baseUrl: "http://localhost:1" }],
        ["a blank variable", {}, { CLOCKIFY_REGION: " " }, { region: "eu", subdomain: "acme" }],
        ["--subdomain, which keeps the region", { subdomain: "other" }, {}, { region: "eu", subdomain: "other" }],
        ["--workspace, which keeps the route", { workspace: "flag-ws" }, {}, { region: "eu", subdomain: "acme" }],
    ])("never mixes the route of the rc file into another: %s", (_label, flags, env, route) => {
        writeFileSync(join(home, "clockifyrc.json"), JSON.stringify({ workspaceId: "rc-ws", region: "eu", subdomain: "acme" }));
        const { workspaceId, ...rest } = loadConfig(flags, envWithHome(env));
        expect(workspaceId).toBe("workspace" in flags ? "flag-ws" : "rc-ws");
        expect(rest).toEqual(route);
    });

    it("rejects legacy rc-file apiKey secrets with migration guidance", () => {
        writeFileSync(join(home, "clockifyrc.json"), JSON.stringify({ apiKey: "legacy-secret" }));
        expect(() => loadConfig({}, envWithHome())).toThrow(/remove apiKey.*CLOCKIFY_API_KEY/i);
        expect(() => loadConfig({}, envWithHome())).not.toThrow(/failed to read/);
    });

    it("rejects any credential-shaped rc-file key, not only apiKey", () => {
        for (const key of ["api_key", "addonToken", "CLOCKIFY_API_KEY", "password"]) {
            writeFileSync(join(home, "clockifyrc.json"), JSON.stringify({ [key]: "secret" }));
            expect(() => loadConfig({}, envWithHome()), key).toThrow(
                new RegExp(`remove ${key}.*CLOCKIFY_API_KEY`),
            );
        }
    });

    it("rejects an rc file whose JSON is not an object", () => {
        for (const body of ["null", "[]", '"workspace"']) {
            writeFileSync(join(home, "clockifyrc.json"), body);
            expect(() => loadConfig({}, envWithHome()), body).toThrow(/must contain a JSON object/);
        }
    });

    it("treats a blank CLOCKIFY_HOME as unset instead of reading the current directory", () => {
        const cwd = process.cwd();
        const realHome = mkdtempSync(join(tmpdir(), "clk115-home-"));
        vi.stubEnv("HOME", realHome);
        vi.stubEnv("USERPROFILE", realHome);
        writeFileSync(join(home, "clockifyrc.json"), JSON.stringify({ workspaceId: "planted" }));
        process.chdir(home);
        try {
            expect(loadConfig({}, { CLOCKIFY_HOME: "" })).toEqual({});
        } finally {
            process.chdir(cwd);
            vi.unstubAllEnvs();
            rmSync(realHome, { recursive: true, force: true });
        }
    });

    it("throws a helpful message on malformed rc file", () => {
        writeFileSync(join(home, "clockifyrc.json"), "{ not json }");
        expect(() => loadConfig({}, envWithHome())).toThrow(/failed to read Clockify rc file/);
    });
});

describe("missing configuration", () => {
    it("returns the workspace when present", () => {
        expect(requireWorkspaceId({ workspaceId: "ws" })).toBe("ws");
    });

    it("names the missing input", () => {
        expect(missingApiKey({}).message).toMatch(/Clockify API key not set\. Set CLOCKIFY_API_KEY .* `clk115 auth login`/);
        expect(missingApiKey({ profile: "work" }).message).toMatch(/profile "work" has no stored key for this host.*--profile work/);
        expect(() => requireWorkspaceId({})).toThrow(/Clockify workspace ID not set/);
    });
});

describe("profiles", () => {
    const rc = () => join(home, "clockifyrc.json");
    const write = (value: unknown) => {
        writeFileSync(rc(), JSON.stringify(value));
    };
    const profiles = { work: { workspaceId: "work-ws", region: "eu" }, play: { workspaceId: "play-ws" } };

    it("uses the current profile, without the routing of the rest of the file", () => {
        write({ workspaceId: "plain-ws", subdomain: "acme", profile: "play", profiles });
        expect(loadConfig({}, envWithHome())).toEqual({ profile: "play", workspaceId: "play-ws" });
    });

    it.each([
        ["--profile over CLOCKIFY_PROFILE and the file", { profile: "work" }, { CLOCKIFY_PROFILE: "play" }, "work"],
        ["CLOCKIFY_PROFILE over the file", {}, { CLOCKIFY_PROFILE: "work" }, "work"],
        ["the file when CLOCKIFY_PROFILE is blank", {}, { CLOCKIFY_PROFILE: " " }, "play"],
    ])("prefers %s", (_label, flags, env, expected) => {
        write({ profile: "play", profiles });
        expect(loadConfig(flags, envWithHome(env)).profile).toBe(expected);
    });

    it("lets CLOCKIFY_API_KEY win over the current profile", () => {
        write({ workspaceId: "plain-ws", profile: "play", profiles });
        expect(loadConfig({}, envWithHome({ CLOCKIFY_API_KEY: "env-key" }))).toEqual({
            apiKey: "env-key",
            workspaceId: "plain-ws",
        });
    });

    it("lets an explicit --profile win over the whole environment", () => {
        write({ profiles });
        const env = { CLOCKIFY_API_KEY: "env-key", CLOCKIFY_WORKSPACE_ID: "env-ws", CLOCKIFY_BASE_URL: "http://localhost:1" };
        expect(loadConfig({ profile: "play" }, envWithHome(env))).toEqual({ profile: "play", workspaceId: "play-ws" });
    });

    it("lets flags win over a profile, and the environment over the current one", () => {
        write({ profile: "work", profiles });
        expect(loadConfig({ workspace: "flag-ws" }, envWithHome()).workspaceId).toBe("flag-ws");
        expect(loadConfig({}, envWithHome({ CLOCKIFY_WORKSPACE_ID: "env-ws" })).workspaceId).toBe("env-ws");
    });

    it("refuses a key and a profile that are both in the environment", () => {
        write({ profiles });
        expect(() => loadConfig({}, envWithHome({ CLOCKIFY_API_KEY: "k", CLOCKIFY_PROFILE: "work" }))).toThrow(/provide only one/);
    });

    it.each([
        ["toString", { profiles }, /Unknown profile "toString"\. Provide one of: work, play\./],
        ["work", {}, /Unknown profile "work"\. Run `clk115 auth login`/],
    ])("refuses the unknown profile %s", (profile, file, message) => {
        write(file);
        expect(() => loadConfig({ profile }, envWithHome())).toThrow(message);
    });

    it.each([
        ["a list", [], /`profiles` must be an object/],
        ["a profile that is not an object", { work: "x" }, /profile "work" must be an object/],
        ["a name with a separator", { "a@b": {} }, /"a@b" is not a profile name/],
        ["a secret", { work: { apiKey: "secret-value" } }, /secret detected: remove apiKey/],
    ])("refuses %s in the file", (_label, value, message) => {
        write({ profiles: value });
        expect(() => loadProfiles(envWithHome())).toThrow(message);
    });

    it("warns about an unknown key in a profile and names the nearest", () => {
        const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
        write({ profiles: { work: { workspaceID: "ws" } } });
        loadProfiles(envWithHome());
        expect(stderr.mock.calls.flat().join("")).toMatch(/"workspaceID"\. Did you mean "workspaceId"/);
        stderr.mockRestore();
    });

    it.each(["", "-x", "a b", 'a"b', "a@b", "x".repeat(65)])("refuses the profile name %j", (name) => {
        expect(() => requireProfileName(name)).toThrow(/is not a profile name/);
    });

    it("saves atomically, privately and beside what the file already holds", () => {
        write({ workspaceId: "plain-ws", somethingElse: [1] });
        saveProfiles({ current: "work", profiles }, envWithHome());
        expect(JSON.parse(readFileSync(rc(), "utf8"))).toEqual({
            workspaceId: "plain-ws",
            somethingElse: [1],
            profile: "work",
            profiles,
        });
        expect(statSync(rc()).mode & 0o777).toBe(0o600);
        expect(readdirSync(home)).toEqual(["clockifyrc.json"]);
    });

    it("leaves the file as it was, and nothing beside it, when it cannot be replaced", () => {
        write({ workspaceId: "plain-ws" });
        vi.mocked(renameSync).mockImplementationOnce(() => {
            throw new Error("EPERM: operation not permitted, rename");
        });
        expect(() => saveProfiles({ current: "work", profiles }, envWithHome())).toThrow("EPERM");
        expect(JSON.parse(readFileSync(rc(), "utf8"))).toEqual({ workspaceId: "plain-ws" });
        expect(readdirSync(home)).toEqual(["clockifyrc.json"]);
    });

    it("removes the selection and the profiles that are gone", () => {
        write({ workspaceId: "plain-ws", profile: "work", profiles });
        saveProfiles({ current: undefined, profiles: {} }, envWithHome());
        expect(JSON.parse(readFileSync(rc(), "utf8"))).toEqual({ workspaceId: "plain-ws" });
    });

    it("creates the file, and its directory, on the first save", () => {
        const env = { CLOCKIFY_HOME: join(home, "new", "dir") };
        saveProfiles({ current: "work", profiles }, env);
        expect(loadProfiles(env)).toEqual({ current: "work", profiles });
    });

    it("writes through a symbolic link instead of replacing it", () => {
        const target = join(home, "dotfiles.json");
        writeFileSync(target, "{}");
        symlinkSync(target, rc());
        saveProfiles({ current: "work", profiles }, envWithHome());
        expect(lstatSync(rc()).isSymbolicLink()).toBe(true);
        expect(JSON.parse(readFileSync(target, "utf8"))).toMatchObject({ profile: "work" });
    });

    it("logs in from flags and the stored profile only", () => {
        vi.stubEnv("CLOCKIFY_WORKSPACE_ID", "env-ws");
        expect(loginConfig("work", { workspace: "flag-ws" }, profiles)).toEqual({ profile: "work", workspaceId: "flag-ws", region: "eu" });
        expect(loginConfig("work", { baseUrl: "http://localhost:1" }, profiles)).toEqual({
            profile: "work",
            workspaceId: "work-ws",
            baseUrl: "http://localhost:1",
        });
        expect(loginConfig("new", {}, profiles)).toEqual({ profile: "new" });
        vi.unstubAllEnvs();
    });
});
