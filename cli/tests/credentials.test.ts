import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildClient } from "../src/client.js";
import {
    credentialAccount,
    macosKeychain,
    readSecret,
    requireStorableKey,
    secretService,
    storedApiKey,
    storeVerified,
    systemCredentialStore,
    type CredentialStore,
} from "../src/credentials.js";

const KEY = Buffer.from("made up for this test").toString("base64");
let dir: string;

beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "clk115-"));
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
});

function program(source: string): string {
    const file = path.join(dir, "helper.mjs");
    writeFileSync(file, `#!${process.execPath}\n${source}\n`);
    chmodSync(file, 0o755);
    return file;
}

describe("the account of a stored key", () => {
    it.each([
        [{ profile: "work" }, "work@global"],
        [{ profile: "work", region: "eu" }, "work@eu"],
        [{ profile: "work", region: "eu", subdomain: "acme" }, "work@acme.eu"],
        [{ profile: "work", baseUrl: "http://localhost:4010/api/v1" }, "work@http://localhost:4010"],
        [{ profile: "work", baseUrl: "http://[::1]:4010/api/v1" }, "work@http://[::1]:4010"],
        [{ profile: "work", baseUrl: "https://API.clockify.me/api/v1" }, "work@https://api.clockify.me"],
        [{ profile: "work", baseUrl: "not a url" }, "work@invalid-base-url"],
    ])("of %j is %s", (config, account) => {
        expect(credentialAccount(config)).toBe(account);
    });

    it("differs for every host and scheme, whichever way the host is named", () => {
        const hosts = [
            {},
            { region: "eu" },
            { region: "eu", subdomain: "acme" },
            ...["http", "https"].flatMap((scheme) =>
                ["global", "eu", "acme.eu"].map((host) => ({ baseUrl: `${scheme}://${host}/api/v1` })),
            ),
        ];
        const accounts = hosts.map((host) => credentialAccount({ profile: "work", ...host }));
        expect(new Set(accounts).size).toBe(hosts.length);
        expect(accounts).not.toContain(undefined);
    });

    it.each([
        { profile: 'work" -w "x' },
        { profile: "work", region: 'eu" "' },
        { profile: "work", region: "eu", subdomain: "a\nb" },
        { profile: "work", region: "eu\\" },
        { region: "eu" },
        { profile: "work", baseUrl: "ftp://localhost/api/v1" },
    ])("does not exist for what could end its quoting or is no host: %j", (config) => {
        expect(credentialAccount(config)).toBeUndefined();
    });

    it("is never found for another host", async () => {
        const get = vi.fn<CredentialStore["get"]>(async (account) => (account === "work@global" ? KEY : undefined));
        const store = () => ({ get }) as unknown as CredentialStore;
        expect(await storedApiKey({ profile: "work" }, store)).toBe(KEY);
        expect(await storedApiKey({ profile: "work", baseUrl: "https://api.clockify.me.evil.example" }, store)).toBeUndefined();
        expect(await storedApiKey({ profile: "work", baseUrl: "http://global/api/v1" }, store)).toBeUndefined();
        expect(await storedApiKey({}, store)).toBeUndefined();
        expect(await storedApiKey({ profile: "work", region: "eu/x" }, store)).toBeUndefined();
        expect(get).toHaveBeenCalledTimes(3);
    });
});

describe("buildClient", () => {
    const store = (key: string | undefined) => () => ({ get: async () => key }) as unknown as CredentialStore;

    it("sends the profile's stored key", async () => {
        let sent: string | null = null;
        vi.stubGlobal("fetch", async (_url: unknown, init: RequestInit) => {
            sent = new Headers(init.headers).get("x-api-key");
            return Response.json([]);
        });
        const client = await buildClient({ profile: "work" }, undefined, store(KEY));
        await client.workspaces.list();
        vi.unstubAllGlobals();
        expect(sent).toBe(KEY);
    });

    it("never reads the store when the configuration has a key", async () => {
        const unread = vi.fn<() => CredentialStore>();
        await buildClient({ apiKey: "k", profile: "work" }, undefined, unread);
        expect(unread).not.toHaveBeenCalled();
    });

    it("says how to log in when the profile has no key", async () => {
        await expect(buildClient({ profile: "work" }, undefined, store(undefined))).rejects.toThrow(/auth login --profile work/);
        await expect(buildClient({})).rejects.toThrow(/Set CLOCKIFY_API_KEY/);
    });
});

describe("a key that is stored", () => {
    it.each([`${KEY}\n`, ` ${KEY}`, "abcdefgh"])("is trimmed and accepted: %j", (text) => {
        expect(requireStorableKey(text)).toBe(text.trim());
    });

    it.each([
        ["", /No API key was read/],
        ["  \n", /No API key was read/],
        ["short", /does not look like/],
        ['abcdefgh" -T "', /does not look like/],
        ["abcd efgh ijkl", /does not look like/],
        ["abcdefgh\nijklmnop", /does not look like/],
        ["x".repeat(513), /does not look like/],
    ])("is refused, without being repeated: %j", (text, message) => {
        expect(() => requireStorableKey(text)).toThrow(message);
        try {
            requireStorableKey(text);
        } catch (err) {
            if (text.trim() !== "") expect((err as Error).message).not.toContain(text.trim());
        }
    });

    const damaging = (damage: (secret: string) => string | undefined, before?: string) => {
        const kept = new Map(before === undefined ? [] : [["work@global", before]]);
        const store: CredentialStore = {
            name: "a test store",
            get: async (account) => kept.get(account),
            set: async (account, secret) => {
                const written = secret === KEY ? damage(secret) : secret;
                if (written !== undefined) kept.set(account, written);
            },
            delete: async (account) => kept.delete(account),
        };
        return { kept, store };
    };

    it.each([undefined, "key-before"])("is read back, and can be put back to %s", async (before) => {
        const { kept, store } = damaging((secret) => secret, before);
        const undo = await storeVerified(store, "work@global", KEY);
        expect([...kept]).toEqual([["work@global", KEY]]);
        await undo();
        expect(kept.get("work@global")).toBe(before);
    });

    it.each([undefined, "key-before"])("puts back %s when reading the new key back throws, and says so", async (before) => {
        const { kept, store } = damaging((secret) => secret, before);
        const unreadable = new Error("read refused");
        let reads = 0;
        const failing: CredentialStore = { ...store, get: async (account) => (++reads === 2 ? Promise.reject(unreadable) : store.get(account)) };

        const failure = (await storeVerified(failing, "work@global", KEY).catch((err: unknown) => err)) as Error;

        expect(failure.message).toMatch(/Could not read the API key back from a test store \(reading it failed\)\./);
        expect(failure.message).not.toContain("read refused");
        expect(failure.message).toContain(before === undefined ? "The new key was removed again." : "The key stored before it is back.");
        expect(failure.message).not.toContain(KEY);
        expect(failure.cause).toBe(unreadable);
        expect(kept.get("work@global")).toBe(before);
    });

    it("does not claim the new key was dropped when putting the old one back fails", async () => {
        const { kept, store } = damaging((secret) => `${secret}x`, "key-before");
        const stuck: CredentialStore = {
            ...store,
            set: async (account, secret) => {
                if (secret === "key-before") throw new Error("store locked");
                await store.set(account, secret);
            },
        };

        const failure = (await storeVerified(stuck, "work@global", KEY).catch((err: unknown) => err)) as Error;

        expect(failure.message).toMatch(/Could not read the API key back from a test store\./);
        expect(failure.message).toContain("Putting back the key stored before it failed (the store refused it)");
        expect(failure.message).not.toContain("store locked");
        expect(failure.message).not.toMatch(/not kept|is back/);
        expect(failure.message).not.toContain(KEY);
        expect(kept.get("work@global")).not.toBe("key-before");
    });

    it("does not repeat a store's own message, which can carry either key", async () => {
        const { store } = damaging((secret) => secret, "key-before");
        let reads = 0;
        const leaking: CredentialStore = {
            ...store,
            get: async (account) => (++reads === 2 ? Promise.reject(new Error(`helper printed ${KEY}`)) : store.get(account)),
            set: async (account, secret) => {
                if (secret === "key-before") throw new Error("helper printed key-before");
                await store.set(account, secret);
            },
        };

        const failure = (await storeVerified(leaking, "work@global", KEY).catch((err: unknown) => err)) as Error;

        expect(failure.message).toMatch(/Could not read the API key back from a test store/);
        expect(failure.message).not.toContain(KEY);
        expect(failure.message).not.toContain("key-before");
        expect(failure.message).toMatch(/may still hold the new key/);
    });

    it("does not claim the key before it is back when the store keeps something else", async () => {
        const { kept, store } = damaging((secret) => `${secret}x`, "key-before");
        const mangling: CredentialStore = { ...store, set: async (account, secret) => void kept.set(account, `${secret}x`) };

        const failure = (await storeVerified(mangling, "work@global", KEY).catch((err: unknown) => err)) as Error;

        expect(failure.message).not.toMatch(/is back|removed again/);
        expect(failure.message).toMatch(/could not be confirmed/);
        expect(failure.message).not.toContain(KEY);
    });

    it.each([
        ["nothing", () => undefined],
        ["an empty key", () => ""],
        ["another key", (secret: string) => `${secret}x`],
    ])("is not kept when the store kept %s, and the one before it stays", async (_label, damage) => {
        for (const before of [undefined, "key-before"]) {
            const { kept, store } = damaging(damage, before);
            await expect(storeVerified(store, "work@global", KEY)).rejects.toThrow(/Could not read the API key back from a test store/);
            expect(kept.get("work@global")).toBe(before);
        }
    });
});

describe("the key prompt", () => {
    const stdin = (tty: boolean) => {
        const stream = Object.assign(new PassThrough(), { isTTY: tty, setRawMode: () => stream });
        vi.spyOn(process, "stdin", "get").mockReturnValue(stream as unknown as typeof process.stdin);
        return stream;
    };

    it("reads stdin to its end when it is not a terminal", async () => {
        const stream = stdin(false);
        stream.end(`${KEY}\n`);
        expect(await readSecret()).toBe(`${KEY}\n`);
    });

    it("never echoes what is typed at a terminal", async () => {
        const stream = stdin(true);
        const printed: string[] = [];
        const record = (chunk: unknown) => {
            printed.push(String(chunk));
            return true;
        };
        vi.spyOn(process.stderr, "write").mockImplementation(record);
        vi.spyOn(process.stdout, "write").mockImplementation(record);
        const answer = readSecret();
        stream.write(`${KEY}\r`);
        expect(await answer).toBe(KEY);
        expect(printed.join("")).toBe("Clockify API key (hidden): \n");
    });

    it.each([
        ["Ctrl-C", "abc\u0003", { name: "AlreadyReportedError", exitCode: 130 }],
        ["Ctrl-D", "\u0004", { name: "UsageError", message: expect.stringContaining("No API key was read") as string }],
    ])("ends with an error on %s", async (_label, keys, failure) => {
        const stream = stdin(true);
        vi.spyOn(process.stderr, "write").mockReturnValue(true);
        const answer = readSecret();
        stream.write(keys);
        await expect(answer).rejects.toMatchObject(failure);
    });
});

describe("the system store", () => {
    it.each([
        ["darwin", "the macOS keychain"],
        ["linux", "the Secret Service keyring"],
    ] as const)("on %s is %s", (platform, name) => {
        expect(systemCredentialStore(platform).name).toBe(name);
    });

    it("fails closed on a platform without one", () => {
        expect(() => systemCredentialStore("win32")).toThrow(/no credential store on win32; set CLOCKIFY_API_KEY/);
    });
});

describe("the macOS keychain", () => {
    it("gets the secret on stdin, never as an argument or in the environment", async () => {
        vi.stubEnv("CLOCKIFY_API_KEY", "ambient-key");
        vi.stubEnv("CLOCKIFY_ADDON_TOKEN", "ambient-token");
        const seen = path.join(dir, "seen.json");
        const command = program(`
            import { readFileSync, writeFileSync } from "node:fs";
            writeFileSync(${JSON.stringify(seen)}, JSON.stringify({
                args: process.argv.slice(2), stdin: readFileSync(0, "utf8"),
                env: ["CLOCKIFY_API_KEY", "CLOCKIFY_ADDON_TOKEN"].filter((name) => name in process.env),
            }));`);
        await macosKeychain(command).set("work@global", KEY);
        expect(JSON.parse(readFileSync(seen, "utf8"))).toEqual({
            args: ["-i"],
            stdin: `"add-generic-password" "-U" "-s" "clockify115-cli" "-a" "work@global" "-w" "${KEY}"\n`,
            env: [],
        });
    });

    it("tells a missing item from a failure", async () => {
        const missing = macosKeychain(program("process.exit(44);"));
        expect(await missing.get("work@global")).toBeUndefined();
        expect(await missing.delete("work@global")).toBe(false);
        const locked = macosKeychain(program('console.error("User interaction is not allowed."); process.exit(36);'));
        await expect(locked.get("work@global")).rejects.toThrow("Could not read the API key in the macOS keychain: User interaction is not allowed.");
        await expect(locked.delete("work@global")).rejects.toThrow(/Could not delete/);
        await expect(locked.set("work@global", KEY)).rejects.toThrow(/Could not store/);
        await expect(macosKeychain(program("process.exit(1);")).get("a@global")).rejects.toThrow(/exit 1$/);
    });

    it("notices that nothing was kept although the program exited 0", async () => {
        const forgetful = macosKeychain(program('process.exit(process.argv[2] === "-i" ? 0 : 44);'));
        await expect(storeVerified(forgetful, "work@global", KEY)).rejects.toThrow(/Could not read the API key back/);
    });

    it("names its program when that is missing, and leaves no timer behind", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const absent = path.join(dir, "absent");
        await expect(macosKeychain(absent).get("work@global")).rejects.toThrow(
            `Could not run ${absent}: spawn ${absent} ENOENT. Set CLOCKIFY_API_KEY instead.`,
        );
        expect(vi.getTimerCount()).toBe(0);
    });

    it("ends a program that does not answer", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const silent = macosKeychain(program("setInterval(() => undefined, 1000);")).get("work@global");
        const failure = expect(silent).rejects.toThrow(/Could not read .* exit by signal$/);
        await vi.advanceTimersByTimeAsync(120_000);
        await failure;
    });

    describe.runIf(process.platform === "darwin")("with a real, temporary keychain", () => {
        let file: string;

        beforeEach(() => {
            file = path.join(dir, "test.keychain-db");
            execFileSync("/usr/bin/security", ["create-keychain", "-p", "test", file]);
        });

        afterEach(() => {
            if (existsSync(file)) execFileSync("/usr/bin/security", ["delete-keychain", file]);
        });

        it("keeps, replaces, separates and deletes keys", async () => {
            const store = macosKeychain("/usr/bin/security", [file]);
            expect(await store.get("work@global")).toBeUndefined();
            await storeVerified(store, "work@global", KEY);
            await storeVerified(store, "work@eu", `${KEY}x`);
            expect(await store.get("work@global")).toBe(KEY);
            await storeVerified(store, "work@global", "replaced-key");
            expect(await store.get("work@global")).toBe("replaced-key");
            expect(await store.delete("work@global")).toBe(true);
            expect(await store.delete("work@global")).toBe(false);
            expect(await store.get("work@eu")).toBe(`${KEY}x`);
        });
    });
});

describe("the Secret Service keyring", () => {
    const fake = () =>
        secretService(
            program(`
                import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
                const [verb, ...args] = process.argv.slice(2);
                const file = ${JSON.stringify(dir)} + "/" + args.slice(-4).join("_").replace(/[^a-z0-9_-]/gi, ".");
                if (verb === "store") writeFileSync(file, readFileSync(0, "utf8"));
                else if (!existsSync(file)) process.exit(1);
                else if (verb === "lookup") process.stdout.write(readFileSync(file, "utf8"));
                else rmSync(file);`),
        );

    it("keeps, replaces and deletes a key given on stdin", async () => {
        const store = fake();
        expect(await store.get("work@global")).toBeUndefined();
        expect(await store.delete("work@global")).toBe(false);
        await storeVerified(store, "work@global", KEY);
        await storeVerified(store, "work@global", "replaced-key");
        expect(await store.get("work@global")).toBe("replaced-key");
        expect(await store.delete("work@global")).toBe(true);
        expect(await store.get("work@global")).toBeUndefined();
    });

    it("reports a keyring that cannot be reached", async () => {
        const store = secretService(program('console.error("Cannot autolaunch D-Bus"); process.exit(1);'));
        await expect(store.get("a@global")).rejects.toThrow(/Cannot autolaunch D-Bus/);
        await expect(store.set("a@global", KEY)).rejects.toThrow(/Could not store/);
        await expect(store.delete("a@global")).rejects.toThrow(/Could not read/);
    });

    it.each([
        ["was killed", 'process.kill(process.pid, "SIGKILL"); setInterval(() => undefined, 1000);', /exit by signal$/],
        ["failed without a reason", "process.exit(2);", /exit 2$/],
        ["answered nothing", "process.exit(0);", /exit 0$/],
    ])("does not take a program that %s for a key that is not stored", async (_label, source, message) => {
        const store = secretService(program(source));
        await expect(store.get("a@global")).rejects.toThrow(message);
        await expect(store.delete("a@global")).rejects.toThrow(message);
    });

    it("reports a key it could not clear", async () => {
        const store = secretService(program('if (process.argv[2] === "lookup") process.stdout.write("k"); else process.exit(3);'));
        await expect(store.delete("a@global")).rejects.toThrow(/Could not delete the API key in the Secret Service keyring: exit 3/);
    });
});
