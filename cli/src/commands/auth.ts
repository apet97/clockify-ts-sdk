import { entityId } from "@apet97/clockify115-sdk/operation-receipt";
import type { Command } from "commander";

import { requireHeaderValue, requireRoute, type ClockifyClient } from "../client.js";
import {
    loadProfiles,
    loginConfig,
    missingApiKey,
    requireProfile,
    requireProfileName,
    saveProfile,
    saveProfiles,
    selectedProfile,
} from "../config.js";
import type { CliConfig } from "../config.js";
import { UsageError } from "../failure.js";
import { globalFlags, resolveFlags } from "../flags.js";
import { signalExitCode } from "../interrupts.js";
import { AlreadyReportedError, fixedColumns, printObject, printRecords, printWarning } from "../output.js";
import { printReceipt } from "../receipt.js";

import { resolveBaseContext, rootProgram } from "./helpers.js";
import { leafCommand } from "./leaf-command.js";
import type { Registrar, Services } from "./types.js";

const STATUS_KEYS = ["ok", "source", "profile", "host", "workspaceId", "userId", "user"];
const LIST_KEYS = ["profile", "current", "host", "workspaceId", "key"];

async function keychain(services: Services) {
    const credentials = await import("../credentials.js");
    return { ...credentials, store: services.credentials ?? credentials.systemCredentialStore };
}

async function reachableWorkspace(client: ClockifyClient, wanted: string | undefined) {
    const workspaces: ReadonlyArray<{ id?: string; name?: string }> = await client.workspaces.list();
    const found = workspaces.find(({ id }) => id === wanted);
    if (found?.id !== undefined) return { id: found.id, name: found.name ?? "" };
    const choices = workspaces.map(({ id, name }) => `${id ?? "?"} (${name ?? "unnamed"})`).join(", ");
    throw new UsageError(
        wanted === undefined
            ? `Clockify names no current workspace for this key; pass --workspace with one of: ${choices}.`
            : `This key cannot reach workspace ${wanted}; pass --workspace with one of: ${choices}.`,
    );
}

function childEnvironment({ workspaceId, baseUrl, region, subdomain }: CliConfig, apiKey: string): NodeJS.ProcessEnv {
    const env = Object.fromEntries(
        Object.entries(process.env).filter(([name]) => !/^CLOCKIFY_(?:API_KEY|ADDON_TOKEN|WORKSPACE_ID|BASE_URL|REGION|SUBDOMAIN|PROFILE)$/.test(name)),
    );
    return {
        ...env,
        CLOCKIFY_API_KEY: apiKey,
        ...(workspaceId !== undefined && { CLOCKIFY_WORKSPACE_ID: workspaceId }),
        ...(baseUrl !== undefined && { CLOCKIFY_BASE_URL: baseUrl }),
        ...((region !== undefined || baseUrl === undefined) && { CLOCKIFY_REGION: region ?? "global" }),
        ...(subdomain !== undefined && { CLOCKIFY_SUBDOMAIN: subdomain }),
    };
}

async function runChild(command: string, args: readonly string[], env: NodeJS.ProcessEnv): Promise<number> {
    const { spawn } = await import("node:child_process");
    const child = spawn(command, args, { env, stdio: "inherit" });
    const onTerminal = [process.stdin, process.stdout, process.stderr].some(({ isTTY }) => isTTY);
    const forward = (signal: NodeJS.Signals) => {
        if (signal !== "SIGINT" || !onTerminal) child.kill(signal);
    };
    const signals = ["SIGTERM", "SIGHUP", "SIGINT"] as const;
    for (const signal of signals) process.on(signal, forward);
    try {
        return await new Promise((resolve, reject) => {
            child.on("error", (err) => {
                reject(new Error(`Could not run ${command}: ${err.message}`));
            });
            child.on("close", (code, signal) => {
                resolve(code ?? (signal === null ? 1 : signalExitCode(signal)));
            });
        });
    } finally {
        for (const signal of signals) process.off(signal, forward);
    }
}

/**
 * The next command follows these variables and not the profile, so a write can go to another workspace. A
 * CLOCKIFY_PROFILE with this name changes nothing.
 */
function overrides(profile: string): string[] {
    const set = ["CLOCKIFY_API_KEY", "CLOCKIFY_PROFILE", "CLOCKIFY_WORKSPACE_ID", "CLOCKIFY_BASE_URL", "CLOCKIFY_REGION", "CLOCKIFY_SUBDOMAIN"]
        .filter((name) => process.env[name]?.trim() && !(name === "CLOCKIFY_PROFILE" && process.env[name] === profile));
    if (set.length === 0) return [];
    return [`${set.join(", ")} ${set.length > 1 ? "are set and win" : "is set and wins"} unless you pass --profile.`];
}

export const registerAuthCommand: Registrar = (program, services) => {
    const auth = program.command("auth").description("Keep API keys in the OS keychain, one per named profile.");

    leafCommand(auth, "login", "local")
        .description("Check an API key with Clockify, then keep it in the OS keychain under a profile.")
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 auth login\n" +
                "  $ pass show clockify/sandbox | clk115 auth login --profile sandbox --workspace 64c777ddd3fcab07cfbb210c\n" +
                "\nThe key is read from stdin, or from a hidden prompt in a terminal. It is never an argument and never in the rc file.\n" +
                "The first profile becomes the current one. CLOCKIFY_API_KEY in the environment wins over the current profile.\n" +
                "A new profile uses the global host unless you pass --region, --subdomain or --base-url.\n",
        )
        .action(async function (this: Command) {
            const root = rootProgram(this);
            const flags = globalFlags(root);
            const output = resolveFlags(root);
            const known = loadProfiles();
            const name = requireProfileName(selectedProfile(flags, known.current) ?? "default");
            const config = loginConfig(name, flags, known.profiles);
            const { credentialAccount, credentialHost, readSecret, requireStorableKey, store, storeVerified } = await keychain(services);
            const account = credentialAccount(config);
            if (account === undefined) throw new UsageError(`The host "${credentialHost(config)}" cannot name a stored key.`);
            const credentials = store();

            const apiKey = requireStorableKey(await (services.readSecret ?? readSecret)());
            const client = await services.buildClient({ ...config, apiKey });
            const user = await client.users.getCurrentUser();
            const workspace = await reachableWorkspace(client, config.workspaceId ?? user.activeWorkspace ?? user.defaultWorkspace);

            const undo = await storeVerified(credentials, account, apiKey);
            const { profile: _name, ...routing } = { ...config, workspaceId: workspace.id };
            let saved;
            try {
                saved = saveProfile(name, routing);
            } catch (err) {
                const undoFailure = await undo();
                if (undoFailure === undefined) throw err;
                throw new Error(
                    `${err instanceof Error ? err.message : String(err)} Putting back the API key stored before failed (${undoFailure}); check ${credentials.name}.`,
                    { cause: err },
                );
            }
            const { current, previous } = saved;
            const replaced = previous && credentialAccount({ ...previous, profile: name });
            const warnings = overrides(name);
            if (replaced !== undefined && replaced !== account) {
                await credentials.delete(replaced).catch((err: unknown) => {
                    const reason = err instanceof Error ? err.message : String(err);
                    warnings.push(`The replaced key, ${replaced}, is still in ${credentials.name}: ${reason}`);
                });
            }
            for (const warning of warnings) printWarning(warning, output);
            printReceipt(
                {
                    ok: true,
                    action: "auth.login",
                    entity: "profile",
                    ids: { profile: name, workspaceId: workspace.id, userId: entityId(user) ?? "" },
                    data: {
                        profile: name,
                        current: current === name,
                        host: credentialHost(config),
                        workspaceId: workspace.id,
                        workspace: workspace.name,
                        user: user.name,
                        storedIn: credentials.name,
                    },
                    warnings,
                    next: [
                        current === name
                            ? { command: "clk115 status", reason: "Show the workspace and the running timer." }
                            : { command: `clk115 auth use ${name}`, reason: `The current profile is still ${current}.` },
                    ],
                },
                output,
            );
        });

    leafCommand(auth, "status", "read")
        .description("Show which credential is used, and check it with Clockify.")
        .addHelpText("after", "\nExamples:\n  $ clk115 auth status\n  $ clk115 auth status --profile sandbox --json\n")
        .action(async function (this: Command) {
            const output = fixedColumns(STATUS_KEYS, resolveFlags(rootProgram(this)));
            const { client, config } = await resolveBaseContext(this, services, output);
            const { credentialHost } = await keychain(services);
            const user = await client.users.getCurrentUser();
            printObject(
                {
                    ok: true,
                    source: config.apiKey === undefined ? "profile" : "CLOCKIFY_API_KEY",
                    ...(config.profile !== undefined && { profile: config.profile }),
                    host: credentialHost(config),
                    workspaceId: config.workspaceId ?? null,
                    userId: entityId(user) ?? null,
                    user: user.name,
                },
                output,
            );
        });

    leafCommand(auth, "list", "read")
        .description("List the profiles and whether each has a key in the keychain.")
        .addHelpText("after", "\nExamples:\n  $ clk115 auth list\n  $ clk115 auth list --json\n")
        .action(async function (this: Command) {
            const output = fixedColumns(LIST_KEYS, resolveFlags(rootProgram(this)));
            const { current, profiles } = loadProfiles();
            const { credentialHost, storedApiKey, store } = await keychain(services);
            const rows = [];
            for (const [profile, routing] of Object.entries(profiles)) {
                const key = await storedApiKey({ ...routing, profile }, store);
                rows.push({
                    profile,
                    current: profile === current,
                    host: credentialHost(routing),
                    workspaceId: routing.workspaceId ?? "",
                    key: key === undefined ? "missing" : "stored",
                });
            }
            printRecords(rows, output);
        });

    leafCommand(auth, "use <profile>", "local")
        .description("Make a profile the current one.")
        .addHelpText("after", "\nExamples:\n  $ clk115 auth use sandbox\n")
        .action(function (this: Command, name: string) {
            const output = resolveFlags(rootProgram(this));
            const { profiles } = loadProfiles();
            const { workspaceId } = requireProfile(profiles, name);
            saveProfiles({ current: name, profiles });
            const warnings = overrides(name);
            for (const warning of warnings) printWarning(warning, output);
            printReceipt(
                {
                    ok: true,
                    action: "auth.use",
                    entity: "profile",
                    ids: { profile: name },
                    data: { profile: name, current: true, workspaceId: workspaceId ?? "" },
                    warnings,
                },
                output,
            );
        });

    leafCommand(auth, "logout", "local")
        .description("Delete a profile and its key from the keychain. The key itself stays valid in Clockify.")
        .addHelpText("after", "\nExamples:\n  $ clk115 auth logout\n  $ clk115 auth logout --profile sandbox\n")
        .action(async function (this: Command) {
            const root = rootProgram(this);
            const output = resolveFlags(root);
            const { current, profiles } = loadProfiles();
            const name = selectedProfile(globalFlags(root), current);
            if (name === undefined) throw new UsageError("No profile is selected; pass --profile <name>.");
            const { [name]: _removed, ...rest } = profiles;
            const { credentialAccount, store } = await keychain(services);
            const account = credentialAccount({ ...requireProfile(profiles, name), profile: name });
            const deleted = account !== undefined && (await store().delete(account));
            saveProfiles({ current: current === name ? undefined : current, profiles: rest });
            printReceipt(
                {
                    ok: true,
                    action: "auth.logout",
                    entity: "profile",
                    ids: { profile: name },
                    data: { profile: name, key: deleted ? "deleted" : "was not stored" },
                    changed: { deleted: [{ type: "profile", id: name }] },
                },
                output,
            );
        });

    leafCommand(auth, "exec <command...>", "local")
        .description("Run a program with the selected credential in its environment.")
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 auth exec -- clockify115-mcp\n" +
                "  $ clk115 auth exec --profile sandbox -- node nightly-export.mjs\n" +
                "\nThe program gets CLOCKIFY_API_KEY with the workspace and host it belongs to. The key, add-on token, profile,\n" +
                "workspace and host variables of this environment are not passed on.\n",
        )
        .action(async function (this: Command, [command = "", ...args]: string[]) {
            const config = services.loadConfig(globalFlags(rootProgram(this)));
            await requireRoute(config);
            const { storedApiKey, store } = await keychain(services);
            const apiKey = config.apiKey ?? (await storedApiKey(config, store));
            if (apiKey === undefined) throw missingApiKey(config);
            const code = await runChild(command, args, childEnvironment(config, requireHeaderValue(apiKey)));
            if (code !== 0) throw new AlreadyReportedError(code);
        });
};
