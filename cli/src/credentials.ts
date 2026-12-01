import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";

import type { CliConfig } from "./config.js";
import { UsageError } from "./failure.js";
import { signalExitCode } from "./interrupts.js";
import { AlreadyReportedError } from "./output.js";

export interface CredentialStore {
    readonly name: string;
    get: (account: string) => Promise<string | undefined>;
    set: (account: string, secret: string) => Promise<void>;
    delete: (account: string) => Promise<boolean>;
}

interface Finished {
    readonly code: number | null;
    readonly stdout: string;
    readonly stderr: string;
}

const SERVICE = "clockify115-cli";
const ITEM_NOT_FOUND = 44;
const PROMPT_TIMEOUT_MS = 120_000;
const NOTHING_READ = "No API key was read; provide it on stdin or at the prompt.";

export function credentialHost({ baseUrl, region, subdomain }: CliConfig): string {
    if (baseUrl !== undefined) return URL.canParse(baseUrl) ? new URL(baseUrl).host : "invalid-base-url";
    return subdomain === undefined ? (region ?? "global") : `${subdomain}.${region ?? "global"}`;
}

export function credentialAccount(config: CliConfig): string {
    const account = `${config.profile ?? ""}@${credentialHost(config)}`;
    if (!/^[A-Za-z0-9_-]+@[A-Za-z0-9.:[\]-]+$/.test(account)) {
        throw new UsageError(`The profile or host in "${account}" cannot name a stored key.`);
    }
    return account;
}

async function run(command: string, args: readonly string[], input = ""): Promise<Finished> {
    const { CLOCKIFY_API_KEY: _key, CLOCKIFY_ADDON_TOKEN: _token, ...env } = process.env;
    const child = spawn(command, args, { env, stdio: ["pipe", "pipe", "pipe"] });
    const timer = setTimeout(() => child.kill(), PROMPT_TIMEOUT_MS);
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (text: string) => (stdout += text));
    child.stderr.setEncoding("utf8").on("data", (text: string) => (stderr += text));
    child.stdin.on("error", () => undefined);
    child.stdin.end(input);
    try {
        return await new Promise((resolve, reject) => {
            child.on("error", (err) => {
                reject(new Error(`Could not run ${command}: ${err.message}. Set CLOCKIFY_API_KEY instead.`));
            });
            child.on("close", (code) => {
                resolve({ code, stdout, stderr });
            });
        });
    } finally {
        clearTimeout(timer);
    }
}

function failed(store: string, action: string, { code, stderr }: Finished): Error {
    const reason = stderr.trim().slice(0, 300) || `exit ${code ?? "by signal"}`;
    return new Error(`Could not ${action} the API key in ${store}: ${reason}`);
}

export function macosKeychain(command = "/usr/bin/security", keychain: readonly string[] = []): CredentialStore {
    const name = "the macOS keychain";
    const item = (account: string) => ["-s", SERVICE, "-a", account];
    return {
        name,
        async get(account) {
            const result = await run(command, ["find-generic-password", ...item(account), "-w", ...keychain]);
            if (result.code === ITEM_NOT_FOUND) return undefined;
            if (result.code !== 0) throw failed(name, "read", result);
            return result.stdout.replace(/\n$/, "");
        },
        async set(account, secret) {
            const words = ["add-generic-password", "-U", ...item(account), "-w", secret, ...keychain];
            const result = await run(command, ["-i"], `${words.map((word) => `"${word}"`).join(" ")}\n`);
            if (result.code !== 0) throw failed(name, "store", result);
        },
        async delete(account) {
            const result = await run(command, ["delete-generic-password", ...item(account), ...keychain]);
            if (result.code === ITEM_NOT_FOUND) return false;
            if (result.code !== 0) throw failed(name, "delete", result);
            return true;
        },
    };
}

export function secretService(command = "secret-tool"): CredentialStore {
    const name = "the Secret Service keyring";
    const item = (account: string) => ["service", SERVICE, "account", account];
    const get = async (account: string) => {
        const result = await run(command, ["lookup", ...item(account)]);
        if (result.code === 0 && result.stdout !== "") return result.stdout;
        if (result.code === 1 && result.stderr.trim() === "") return undefined;
        throw failed(name, "read", result);
    };
    return {
        name,
        get,
        async set(account, secret) {
            const result = await run(command, ["store", "--label", `clk115 ${account}`, ...item(account)], secret);
            if (result.code !== 0) throw failed(name, "store", result);
        },
        async delete(account) {
            if ((await get(account)) === undefined) return false;
            const result = await run(command, ["clear", ...item(account)]);
            if (result.code !== 0) throw failed(name, "delete", result);
            return true;
        },
    };
}

export function systemCredentialStore(platform: NodeJS.Platform = process.platform): CredentialStore {
    if (platform === "darwin") return macosKeychain();
    if (platform === "linux") return secretService();
    throw new UsageError(`clk115 has no credential store on ${platform}; set CLOCKIFY_API_KEY in the environment.`);
}

export function requireStorableKey(text: string): string {
    const key = text.trim();
    if (key === "") throw new UsageError(NOTHING_READ);
    if (!/^[A-Za-z0-9+/=_.-]{8,512}$/.test(key)) {
        throw new UsageError("That does not look like a Clockify API key; provide the key exactly as Clockify shows it.");
    }
    return key;
}

export async function storeVerified(store: CredentialStore, account: string, key: string): Promise<void> {
    const previous = await store.get(account);
    await store.set(account, key);
    if ((await store.get(account)) === key) return;
    await (previous === undefined ? store.delete(account) : store.set(account, previous)).catch(() => undefined);
    throw new Error(`Could not read the API key back from ${store.name}, so it was not kept. Set CLOCKIFY_API_KEY instead.`);
}

export async function storedApiKey(config: CliConfig, store: () => CredentialStore): Promise<string | undefined> {
    return config.profile === undefined ? undefined : await store().get(credentialAccount(config));
}

export async function readSecret(): Promise<string> {
    if (!process.stdin.isTTY) {
        let text = "";
        for await (const chunk of process.stdin.setEncoding("utf8")) text += chunk as string;
        return text;
    }
    const silent = new Writable({
        write(_chunk, _encoding, done) {
            done();
        },
    });
    const reader = createInterface({ input: process.stdin, output: silent, terminal: true });
    process.stderr.write("Clockify API key (hidden): ");
    try {
        return await new Promise((resolve, reject) => {
            reader.once("line", resolve);
            reader.once("SIGINT", () => {
                reject(new AlreadyReportedError(signalExitCode("SIGINT")));
            });
            reader.once("close", () => {
                reject(new UsageError(NOTHING_READ));
            });
        });
    } finally {
        reader.close();
        process.stderr.write("\n");
    }
}
