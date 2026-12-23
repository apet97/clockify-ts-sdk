import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Services } from "../src/commands/types.js";
import { loadConfig } from "../src/config.js";
import { credentialAccount, type CredentialStore } from "../src/credentials.js";
import { main } from "../src/index.js";

const KEY = Buffer.from("made up for this test").toString("base64");
const WORKSPACES = [
    { id: "ws-a", name: "Alpha" },
    { id: "ws-b", name: "Beta" },
];
const USER = { id: "user-1", name: "Ada", activeWorkspace: "ws-a", defaultWorkspace: "ws-b" };

let home: string;
let keys: Map<string, string>;
let typed: string;
let sent: Array<{ path: string; key: string | null; host: string }>;
let answer: (path: string) => Response;
let out: string[];
let err: string[];

beforeEach(() => {
    home = mkdtempSync(path.join(tmpdir(), "clk115-"));
    for (const name of Object.keys(process.env)) if (name.startsWith("CLOCKIFY_")) vi.stubEnv(name, undefined);
    for (const name of ["API_KEY", "ADDON_TOKEN", "WORKSPACE_ID", "BASE_URL", "REGION", "SUBDOMAIN", "PROFILE"]) vi.stubEnv(`CLOCKIFY_${name}`, "");
    vi.stubEnv("CLOCKIFY_HOME", home);
    keys = new Map();
    typed = `${KEY}\n`;
    sent = [];
    out = [];
    err = [];
    answer = (at) => Response.json(at.endsWith("/user") ? USER : WORKSPACES);
    vi.spyOn(console, "log").mockImplementation((line: unknown) => void out.push(String(line)));
    vi.spyOn(console, "error").mockImplementation((line: unknown) => void err.push(String(line)));
});

afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    rmSync(home, { recursive: true, force: true });
});

const store: CredentialStore = {
    name: "the test keychain",
    get: async (account) => keys.get(account),
    set: async (account, secret) => void keys.set(account, secret),
    delete: async (account) => keys.delete(account),
};

const services: Services = {
    loadConfig,
    credentials: () => store,
    readSecret: async () => typed,
    buildClient: async (config) => {
        const { buildClient } = await import("../src/client.js");
        vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
            const request = new Request(input, init);
            const { pathname, host } = new URL(request.url);
            sent.push({ path: pathname, host, key: request.headers.get("x-api-key") });
            return answer(pathname);
        });
        return await buildClient(config, undefined, () => store);
    },
};

const deletesNothing: Services = {
    ...services,
    credentials: () => ({ ...store, delete: (account) => Promise.reject(new Error(`deleted ${account}`)) }),
};

async function run(...args: string[]) {
    out.length = 0;
    err.length = 0;
    const code = await main(["node", "clk115", ...args], services);
    return { code, out: out.join("\n"), err: err.join("\n") };
}

async function json(...args: string[]): Promise<Record<string, unknown>> {
    const { out: text } = await run("--json", ...args);
    return JSON.parse(text) as Record<string, unknown>;
}

const rcText = () => {
    const file = path.join(home, ".clockifyrc.json");
    return existsSync(file) ? readFileSync(file, "utf8") : "";
};
const rc = () => JSON.parse(rcText()) as unknown;

describe("auth login", () => {
    it("checks the key before it keeps it, and answers without it", async () => {
        const receipt = await json("auth", "login");
        expect(sent.map(({ path: at, key }) => [at, key])).toEqual([["/api/v1/user", KEY], ["/api/v1/workspaces", KEY]]);
        expect([...keys]).toEqual([["default@global", KEY]]);
        expect(rc()).toEqual({ profile: "default", profiles: { default: { workspaceId: "ws-a" } } });
        expect(receipt).toEqual({
            profile: "default",
            current: true,
            host: "global",
            workspaceId: "ws-a",
            workspace: "Alpha",
            user: "Ada",
            storedIn: "the test keychain",
            ok: true,
            action: "auth.login",
            entity: "profile",
            ids: { profile: "default", workspaceId: "ws-a", userId: "user-1" },
            changed: {},
            warnings: [],
            next: [{ command: "clk115 status", reason: "Show the workspace and the running timer." }],
        });
        expect([...out, ...err, rcText()].join("\n")).not.toContain(KEY);
    });

    it("keeps nothing when Clockify refuses the key", async () => {
        answer = () => Response.json({ message: "Full authentication is required", code: 1000 }, { status: 401 });
        const { code, err: text } = await run("--json", "auth", "login");
        expect(code).toBe(1);
        expect(JSON.parse(text)).toMatchObject({ code: "auth_or_permission", status: 401 });
        expect({ keys: keys.size, rc: rcText() }).toEqual({ keys: 0, rc: "" });
        expect(text).not.toContain(KEY);
    });

    it.each([
        ["", /No API key was read/],
        ["not a key at all", /does not look like a Clockify API key/],
    ])("refuses %j before any request", async (text, message) => {
        typed = text;
        const { code, err: printed } = await run("auth", "login");
        expect({ code, sent: sent.length }).toEqual({ code: 2, sent: 0 });
        expect(printed).toMatch(message);
    });

    it("takes the workspace it is told, when the key can reach it", async () => {
        await run("--workspace", "ws-b", "auth", "login");
        expect(rc()).toMatchObject({ profiles: { default: { workspaceId: "ws-b" } } });
        const { code, err: text } = await run("--workspace", "ws-z", "auth", "login", "--profile", "other");
        expect(code).toBe(2);
        expect(text).toContain("cannot reach workspace ws-z; pass --workspace with one of: ws-a (Alpha), ws-b (Beta)");
        expect([...keys.keys()]).toEqual(["default@global"]);
    });

    it("asks for a workspace when Clockify names none", async () => {
        answer = (at) => Response.json(at.endsWith("/user") ? { id: "user-1", name: "Ada" } : WORKSPACES);
        const { code, err: text } = await run("auth", "login");
        expect(code).toBe(2);
        expect(text).toContain("names no current workspace for this key; pass --workspace");
    });

    it("does not read the environment, and says which variable would win", async () => {
        vi.stubEnv("CLOCKIFY_API_KEY", "ambient-key");
        vi.stubEnv("CLOCKIFY_WORKSPACE_ID", "ws-b");
        const receipt = await json("auth", "login");
        expect(rc()).toMatchObject({ profiles: { default: { workspaceId: "ws-a" } } });
        expect(sent.every(({ key }) => key === KEY)).toBe(true);
        expect(receipt.warnings).toEqual(["CLOCKIFY_API_KEY, CLOCKIFY_WORKSPACE_ID are set and win unless you pass --profile."]);
    });

    // A write right after `auth use sandbox` went to the workspace of the exported key.
    it.each([
        ["CLOCKIFY_API_KEY", "ambient-key", ["CLOCKIFY_API_KEY is set and wins unless you pass --profile."]],
        ["CLOCKIFY_WORKSPACE_ID", "ws-b", ["CLOCKIFY_WORKSPACE_ID is set and wins unless you pass --profile."]],
        ["CLOCKIFY_PROFILE", "work", ["CLOCKIFY_PROFILE is set and wins unless you pass --profile."]],
        ["CLOCKIFY_PROFILE", "sandbox", []],
        ["CLOCKIFY_SUBDOMAIN", "sandbox", ["CLOCKIFY_SUBDOMAIN is set and wins unless you pass --profile."]],
    ])("auth use says that %s=%s wins over the new current profile", async (name, value, warnings) => {
        for (const profile of ["work", "sandbox"]) await run("auth", "login", "--profile", profile);
        vi.stubEnv(name, value);
        const receipt = await json("auth", "use", "sandbox");
        expect(receipt).toMatchObject({ ok: true, profile: "sandbox", current: true, warnings });
        expect(err).toHaveLength(warnings.length);
    });

    it("does not send a person back to auth login when only the route is another one", async () => {
        await run("auth", "login");
        const { code, err: text } = await run("--region", "eu", "tags", "list");
        expect(code).toBe(1);
        expect(text).toContain("Leave out --base-url, --region and --subdomain");
        expect(text).not.toContain("auth login");
    });

    it("keeps the current profile when it adds another one", async () => {
        await run("auth", "login", "--profile", "work");
        const receipt = await json("auth", "login", "--profile", "play");
        expect(rc()).toMatchObject({ profile: "work" });
        expect(receipt).toMatchObject({ current: false, next: [{ command: "clk115 auth use play" }] });
    });

    it("replaces the key and drops the one of the host it moved from", async () => {
        await run("auth", "login");
        typed = "replaced-key-value";
        await run("auth", "login");
        expect([...keys]).toEqual([["default@global", "replaced-key-value"]]);
        await run("--base-url", "http://localhost:4010/api/v1", "auth", "login");
        expect([...keys]).toEqual([["default@http://localhost:4010", "replaced-key-value"]]);
        expect(sent.at(-1)!.host).toBe("localhost:4010");
    });

    it("saves the new login when the replaced key cannot be deleted, and names that key", async () => {
        await run("auth", "login");
        out.length = 0;
        err.length = 0;
        const code = await main(["node", "clk115", "--json", "--base-url", "http://localhost:4010/api/v1", "auth", "login"], deletesNothing);
        const warning = "The replaced key, default@global, is still in the test keychain: deleted default@global";
        expect(code).toBe(0);
        expect(JSON.parse(out.join("\n"))).toMatchObject({ ok: true, warnings: [warning] });
        expect(err.join("\n")).toContain(warning);
        expect([...keys.keys()]).toEqual(["default@global", "default@http://localhost:4010"]);
    });

    it("refuses a host that is not Clockify's before the key is sent anywhere", async () => {
        const { code, err: text } = await run("--base-url", "https://clockify.example/api/v1", "auth", "login");
        expect(code).toBe(1);
        expect(text).toContain("not an allowlisted Clockify host");
        expect({ sent: sent.length, keys: keys.size }).toEqual({ sent: 0, keys: 0 });
    });

    it("leaves everything as it was when the key cannot be stored", async () => {
        const failing = (set: CredentialStore["set"]): Services => ({ ...services, credentials: () => ({ ...store, set }) });
        const locked = failing(() => Promise.reject(new Error("locked")));
        expect(await main(["node", "clk115", "auth", "login"], locked)).toBe(1);
        expect(await main(["node", "clk115", "auth", "login"], failing(async () => undefined))).toBe(1);
        expect(err.join("\n")).toContain("Could not read the API key back");
        expect({ keys: keys.size, rc: rcText() }).toEqual({ keys: 0, rc: "" });
        await run("auth", "login");
        const before = rcText();
        expect(await main(["node", "clk115", "--base-url", "http://localhost:4010/api/v1", "auth", "login"], locked)).toBe(1);
        expect({ keys: [...keys], rc: rcText() }).toEqual({ keys: [["default@global", KEY]], rc: before });
    });

    it.each([undefined, "key-before"])("leaves the key as it was (%s) when the profile cannot be saved", async (before) => {
        if (before !== undefined) keys.set("default@global", before);
        writeFileSync(path.join(home, "file"), "");
        vi.stubEnv("CLOCKIFY_HOME", path.join(home, "file", "directory"));
        const { code, err: text } = await run("auth", "login");
        expect(code).toBe(1);
        expect(text).toContain("ENOTDIR");
        expect(keys.get("default@global")).toBe(before);
        expect(text).not.toContain(KEY);
    });

    it("replaces a profile whose host could not name a key", async () => {
        writeFileSync(path.join(home, ".clockifyrc.json"), JSON.stringify({ profiles: { default: { region: "eu " } } }));
        expect(await main(["node", "clk115", "--region", "global", "auth", "login"], deletesNothing)).toBe(0);
        expect([[...keys.keys()], rc()]).toEqual([
            ["default@global"],
            { profile: "default", profiles: { default: { workspaceId: "ws-a", region: "global" } } },
        ]);
    });

    it("replaces nothing when the profile is new, whatever its name", async () => {
        expect(await main(["node", "clk115", "--region", "eu", "auth", "login", "--profile", "constructor"], deletesNothing)).toBe(0);
        expect([...keys.keys()]).toEqual(["constructor@eu"]);
    });

    it("keeps a profile that another login added while the prompt was open", async () => {
        const overlapped: Services = {
            ...services,
            readSecret: async () => {
                await main(["node", "clk115", "auth", "login", "--profile", "other"], services);
                return typed;
            },
        };
        expect(await main(["node", "clk115", "auth", "login", "--profile", "work"], overlapped)).toBe(0);
        expect(rc()).toMatchObject({ profile: "other", profiles: { other: { workspaceId: "ws-a" }, work: { workspaceId: "ws-a" } } });
    });

    it("logs in to the profile that CLOCKIFY_PROFILE selects", async () => {
        await run("auth", "login", "--profile", "work");
        vi.stubEnv("CLOCKIFY_PROFILE", "play");
        expect(await json("auth", "login")).toMatchObject({ profile: "play", current: false });
        expect([...keys.keys()]).toEqual(["work@global", "play@global"]);
    });

    it.each(['a" -w "b', "", " ", "-work", "x".repeat(65)])("refuses the profile name %j before it asks for a key", async (name) => {
        const { code, err: text } = await run("auth", "login", "--profile", name);
        expect({ code, sent: sent.length }).toEqual({ code: 2, sent: 0 });
        expect(text).toContain("is not a profile name");
    });

    it.each(['a" -w "b', "-work", "x".repeat(65)])("refuses the profile name %j of CLOCKIFY_PROFILE too", async (name) => {
        vi.stubEnv("CLOCKIFY_PROFILE", name);
        const { code, err: text } = await run("auth", "login");
        expect({ code, sent: sent.length }).toEqual({ code: 2, sent: 0 });
        expect(text).toContain("is not a profile name");
    });
});

describe("the other auth commands", () => {
    beforeEach(async () => {
        await run("auth", "login", "--profile", "work");
        await run("--workspace", "ws-b", "auth", "login", "--profile", "play");
        sent = [];
    });

    it("status checks the key of the current profile", async () => {
        expect(await json("auth", "status")).toEqual({
            ok: true,
            source: "profile",
            profile: "work",
            host: "global",
            workspaceId: "ws-a",
            userId: "user-1",
            user: "Ada",
        });
        expect(sent).toEqual([{ path: "/api/v1/user", host: "api.clockify.me", key: KEY }]);
    });

    it("status says when the environment is the source", async () => {
        vi.stubEnv("CLOCKIFY_API_KEY", "ambient-key");
        expect(await json("auth", "status")).toEqual({
            ok: true, source: "CLOCKIFY_API_KEY", host: "global", workspaceId: null, userId: "user-1", user: "Ada",
        });
        expect(sent[0]!.key).toBe("ambient-key");
    });

    it.each([
        ["status", "ok, source, profile, host, workspaceId, userId, user"],
        ["list", "profile, current, host, workspaceId, key"],
    ])("%s refuses an unknown column before it asks for anything", async (command, columns) => {
        const asked = vi.spyOn(store, "get");
        const { code, err: text } = await run("auth", command, "--fields", "nme");
        expect({ code, sent, asked: asked.mock.calls }).toEqual({ code: 2, sent: [], asked: [] });
        expect(text).toContain(`Unknown --fields nme. Provide any of: ${columns}.`);
    });

    it("status fails without a key", async () => {
        keys.clear();
        const { code, err: text } = await run("auth", "status");
        expect({ code, sent: sent.length }).toEqual({ code: 1, sent: 0 });
        expect(text).toContain('profile "work" has no stored key for this host');
    });

    it("sends the key of a profile to no other host", async () => {
        const { code } = await run("--base-url", "http://localhost:4010/api/v1", "auth", "status");
        expect({ code, sent: sent.length }).toEqual({ code: 1, sent: 0 });
    });

    it("list shows every profile and whether its key is there", async () => {
        keys.delete("play@global");
        const { out: text } = await run("--json", "auth", "list");
        expect(JSON.parse(text)).toEqual([
            { profile: "work", current: true, host: "global", workspaceId: "ws-a", key: "stored" },
            { profile: "play", current: false, host: "global", workspaceId: "ws-b", key: "missing" },
        ]);
        expect(text).not.toContain(KEY);
    });

    it("list and logout take a profile whose host cannot name a key", async () => {
        writeFileSync(path.join(home, ".clockifyrc.json"), JSON.stringify({ profile: "odd", profiles: { odd: { region: "eu/x" }, work: {} } }));
        const { out: text } = await run("--json", "auth", "list");
        expect((JSON.parse(text) as Array<{ key: string }>).map(({ key }) => key)).toEqual(["missing", "stored"]);
        out.length = 0;
        expect(await main(["node", "clk115", "--json", "auth", "logout"], deletesNothing)).toBe(0);
        expect(JSON.parse(out.join("\n"))).toMatchObject({ profile: "odd", key: "was not stored" });
        expect([[...keys.keys()], rc()]).toEqual([["work@global", "play@global"], { profiles: { work: {} } }]);
    });

    it("use selects a profile that exists", async () => {
        expect(await json("auth", "use", "play")).toMatchObject({ action: "auth.use", ids: { profile: "play" }, workspaceId: "ws-b" });
        expect(rc()).toMatchObject({ profile: "play" });
        const { code, err: text } = await run("auth", "use", "nope");
        expect(code).toBe(2);
        expect(text).toContain("Provide one of: work, play.");
        expect(rc()).toMatchObject({ profile: "play" });
    });

    it("logout deletes the key and the profile, and the selection when it was the current one", async () => {
        expect(await json("auth", "logout", "--profile", "play")).toMatchObject({ key: "deleted", changed: { deleted: [{ id: "play" }] } });
        expect([[...keys.keys()], rc()]).toEqual([["work@global"], { profile: "work", profiles: { work: { workspaceId: "ws-a" } } }]);
        keys.clear();
        expect(await json("auth", "logout")).toMatchObject({ profile: "work", key: "was not stored" });
        expect(rc()).toEqual({});
        expect((await run("auth", "logout")).code).toBe(2);
    });

    it("logout takes the profile that CLOCKIFY_PROFILE selects, and never the current one for an empty --profile", async () => {
        vi.stubEnv("CLOCKIFY_PROFILE", "play");
        expect(await json("auth", "logout")).toMatchObject({ profile: "play", key: "deleted" });
        vi.stubEnv("CLOCKIFY_PROFILE", "");
        expect((await run("auth", "logout", "--profile", "")).code).toBe(2);
        expect([[...keys.keys()], rc()]).toEqual([["work@global"], { profile: "work", profiles: { work: { workspaceId: "ws-a" } } }]);
    });

    it("logout keeps the profile when its key could not be deleted", async () => {
        expect(await main(["node", "clk115", "auth", "logout"], deletesNothing)).toBe(1);
        expect(rc()).toMatchObject({ profile: "work" });
    });

    it("exec gives the program the credential and only that", async () => {
        const seen = path.join(home, "seen.json");
        vi.stubEnv("CLOCKIFY_ADDON_TOKEN", "ambient-token");
        vi.stubEnv("CLOCKIFY_PROFILE", "play");
        vi.stubEnv("UNRELATED", "kept");
        const source = `require("fs").writeFileSync(process.argv[1], JSON.stringify({ args: process.argv.slice(2), env: process.env }))`;
        const { code } = await run("auth", "exec", "--", process.execPath, "-e", source, seen, "--json", "two words");
        const { args, env } = JSON.parse(readFileSync(seen, "utf8")) as { args: string[]; env: Record<string, string> };
        expect({ code, args }).toEqual({ code: 0, args: ["--json", "two words"] });
        expect(Object.fromEntries(Object.entries(env).filter(([name]) => name.startsWith("CLOCKIFY_")))).toEqual({
            CLOCKIFY_API_KEY: KEY,
            CLOCKIFY_WORKSPACE_ID: "ws-b",
            CLOCKIFY_REGION: "global",
            CLOCKIFY_HOME: home,
        });
        expect(env.UNRELATED).toBe("kept");
        expect(out).toEqual([]);
    });

    it.each([
        ["no route", {}, { region: "global" }],
        ["a region", { region: "eu" }, { region: "eu" }],
        ["a subdomain", { region: "eu", subdomain: "acme" }, { region: "eu", subdomain: "acme" }],
        ["a base URL", { baseUrl: "http://localhost:4010/api/v1" }, { baseUrl: "http://localhost:4010/api/v1" }],
    ])("exec sends a program that is this command line to the host of the key: %s", async (_label, route, expected) => {
        const seen = path.join(home, "seen.json");
        const profiles = { work: { workspaceId: "ws-a", ...route } };
        for (const elsewhere of [{ region: "us", subdomain: "other" }, { baseUrl: "http://localhost:9/api/v1" }, { subdomain: "other" }]) {
            writeFileSync(path.join(home, ".clockifyrc.json"), JSON.stringify({ ...elsewhere, profile: "work", profiles }));
            const config = loadConfig();
            keys.set(credentialAccount(config)!, KEY);
            const source = `require("fs").writeFileSync(process.argv[1], JSON.stringify(process.env))`;
            expect((await run("auth", "exec", "--", process.execPath, "-e", source, seen)).code).toBe(0);
            const childEnv = JSON.parse(readFileSync(seen, "utf8")) as NodeJS.ProcessEnv;
            expect(loadConfig({}, childEnv)).toEqual({ apiKey: KEY, workspaceId: "ws-a", ...expected });
        }
    });

    it.each([
        ["two routes", {}, { CLOCKIFY_BASE_URL: "http://localhost:4010/api/v1", CLOCKIFY_REGION: "eu" }, "provide only one of them", 2],
        ["a subdomain of no region", { subdomain: "acme" }, {}, "--subdomain requires --region", 2],
        ["a host with the name of another route", { region: "eu", subdomain: "acme" }, { CLOCKIFY_BASE_URL: "https://acme.eu/api/v1" }, "not an allowlisted Clockify host"],
        ["a host with the name of the global route", {}, { CLOCKIFY_BASE_URL: "http://global/api/v1" }, "must use https:// for non-loopback hosts"],
        ["a region Clockify does not have", {}, { CLOCKIFY_REGION: "mars" }, "Unrecognized Clockify region", 2],
        ["the key of the environment and a foreign host", {}, { CLOCKIFY_API_KEY: "ambient-key", CLOCKIFY_BASE_URL: "https://clockify.example/api/v1" }, "not an allowlisted Clockify host"],
    ])("exec gives no key to a route that no command accepts: %s", async (_label, route, environment, message, expected = 1) => {
        writeFileSync(path.join(home, ".clockifyrc.json"), JSON.stringify({ profile: "work", profiles: { work: { workspaceId: "ws-a", ...route } } }));
        keys.set(credentialAccount(loadConfig())!, KEY);
        for (const [name, value] of Object.entries(environment)) vi.stubEnv(name, value);
        const { code, err: text } = await run("auth", "exec", "--", process.execPath, "-e", "process.exit(7)");
        expect(code).toBe(expected);
        expect(text).toContain(message);
    });

    it("exec does not start the program with a key that no request can carry", async () => {
        vi.stubEnv("CLOCKIFY_API_KEY", "made\nup");
        const { code, err: text } = await run("auth", "exec", "--", process.execPath, "-e", "process.exit(7)");
        expect(code).toBe(2);
        expect(text).toContain("no request header can carry");
        expect(text).not.toContain("made");
    });

    it.each([
        ["process.exit(7)", 7],
        ["process.kill(process.pid, 'SIGTERM'); setTimeout(() => {}, 5000)", 143],
    ])("exec exits as the program did: %s", async (source, expected) => {
        expect((await run("auth", "exec", "--", process.execPath, "-e", source)).code).toBe(expected);
    });

    it("exec passes a termination signal on to the program", async () => {
        const ready = path.join(home, "ready");
        const child = path.join(home, "child.mjs");
        writeFileSync(child, `import { writeFileSync } from "node:fs";
            process.on("SIGTERM", () => process.exit(9));
            setInterval(() => undefined, 1000);
            writeFileSync(${JSON.stringify(ready)}, "");`);
        const repository = path.resolve(import.meta.dirname, "../..");
        const cli = spawn(
            process.execPath,
            ["--import", "tsx", path.join(repository, "cli/src/index.ts"), "auth", "exec", "--", process.execPath, child],
            { cwd: repository, env: { ...process.env, CLOCKIFY_API_KEY: "ambient-key", CLOCKIFY_HOME: home }, stdio: "ignore" },
        );
        const exited = new Promise((resolve) => cli.on("close", resolve));
        try {
            await vi.waitFor(() => {
                expect(existsSync(ready)).toBe(true);
            }, { timeout: 15_000, interval: 25 });
            cli.kill("SIGTERM");
            expect(await exited).toBe(9);
        } finally {
            cli.kill("SIGTERM");
            await exited;
        }
    }, 20_000);

    const started = async (source: string, body: () => Promise<void> | void) => {
        const ready = path.join(home, "ready");
        const child = `const { writeFileSync } = require("fs");
            setTimeout(() => process.exit(99), 18_000);
            ${source}
            writeFileSync(process.argv[1], "");`;
        const running = run("auth", "exec", "--", process.execPath, "-e", child, ready);
        try {
            await vi.waitFor(() => {
                expect(existsSync(ready)).toBe(true);
            }, { timeout: 15_000, interval: 25 });
            await body();
            process.emit("SIGTERM", "SIGTERM");
            return (await running).code;
        } finally {
            process.emit("SIGTERM", "SIGTERM");
            await running;
        }
    };

    it("exec passes a hangup on and listens for signals only while the program runs", async () => {
        const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
        const listening = () => signals.map((signal) => process.listenerCount(signal));
        const before = listening();
        const code = await started(`process.on("SIGHUP", () => process.exit(11));`, async () => {
            expect(listening()).toEqual(before.map((count) => count + 1));
            process.emit("SIGHUP", "SIGHUP");
            await vi.waitFor(() => {
                expect(listening()).toEqual(before);
            }, { timeout: 5_000, interval: 25 });
        });
        expect(code).toBe(11);
    }, 20_000);

    it.each([
        ["a terminal delivered it to both", true, "0"],
        ["nobody else did", false, "1"],
    ])("exec passes an interrupt on only when %s", async (_label, isTTY, interrupts) => {
        const child = `
            let interrupts = 0;
            process.on("SIGINT", () => (interrupts += 1));
            process.on("SIGTERM", () => process.exit(10 + interrupts));`;
        for (const name of ["stdin", "stdout", "stderr"] as const) {
            vi.spyOn(process, name, "get").mockReturnValue({ ...process[name], isTTY: isTTY && name === "stderr" } as never);
        }
        const code = await started(child, async () => {
            process.emit("SIGINT", "SIGINT");
            await new Promise((resolve) => setTimeout(resolve, 100));
        });
        expect(code).toBe(10 + Number(interrupts));
    }, 20_000);

    it("exec fails when the program does not exist, and does not start without a key", async () => {
        const missing = await run("auth", "exec", "--", path.join(home, "absent"));
        expect(missing.code).toBe(1);
        expect(missing.err).toMatch(/Could not run .*absent.*ENOENT/);
        keys.clear();
        const keyless = await run("auth", "exec", "--", process.execPath, "-e", "process.exit(7)");
        expect(keyless.code).toBe(1);
        expect(keyless.err).toContain("has no stored key");
    });

    it("doctor names the profile as the source of the key and contacts nobody", async () => {
        const report = await json("doctor");
        expect(report).toMatchObject({
            ok: true,
            checks: {
                apiKey: { ok: true, source: "profile", value: "profile work (redacted)" },
                workspaceId: { source: "rc" },
            },
        });
        expect(sent).toEqual([]);
        keys.clear();
        expect(await json("doctor")).toMatchObject({
            ok: false,
            checks: { apiKey: { ok: false, source: "profile", recovery: "Run `clk115 auth login --profile work`." } },
            next: ["Run `clk115 auth login --profile work`."],
        });
    });

    it("doctor reports a keychain it cannot read", async () => {
        const failing: Services = { ...services, credentials: () => ({ ...store, get: () => Promise.reject(new Error("locked.")) }) };
        out.length = 0;
        await main(["node", "clk115", "--json", "doctor"], failing);
        expect(JSON.parse(out.join("\n"))).toMatchObject({
            ok: false,
            checks: { apiKey: { ok: false, recovery: "locked. Run `clk115 auth login --profile work`." } },
        });
    });

    it.each(["the environment", "the keychain"])("doctor is not ready with a key from %s that no request can carry", async (source) => {
        if (source === "the environment") vi.stubEnv("CLOCKIFY_API_KEY", "made\nup");
        else keys.set("work@global", "made\nup");
        vi.stubEnv("CLOCKIFY_WORKSPACE_ID", "ws-a");
        const report = await json("doctor");
        expect(report).toMatchObject({
            ok: false,
            readiness: "configuration_incomplete",
            checks: { apiKey: { ok: false, status: "present" } },
            next: [expect.stringContaining("no request header can carry")],
        });
        expect(JSON.stringify(report)).not.toContain("made");
    });

    it("doctor does not name an environment variable that --profile ignores", async () => {
        vi.stubEnv("CLOCKIFY_API_KEY", "ambient-key");
        vi.stubEnv("CLOCKIFY_WORKSPACE_ID", "env-ws");
        expect(await json("--profile", "work", "doctor")).toMatchObject({
            checks: { apiKey: { source: "profile" }, workspaceId: { source: "rc" } },
        });
    });

    it("every command takes the profile's key", async () => {
        answer = () => Response.json([{ id: "t1", name: "focus" }]);
        await run("--json", "tags", "list", "--profile", "play");
        expect(sent).toEqual([{ path: "/api/v1/workspaces/ws-b/tags", host: "api.clockify.me", key: KEY }]);
    });
});
