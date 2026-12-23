import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { UsageError } from "./failure.js";

interface Routing {
    workspaceId?: string;
    baseUrl?: string;
    region?: string;
    subdomain?: string;
}

export interface CliConfig extends Routing {
    apiKey?: string;
    profile?: string;
}

export interface GlobalFlags extends Omit<Routing, "workspaceId"> {
    workspace?: string;
    profile?: string;
}

export interface Profiles {
    readonly current: string | undefined;
    readonly profiles: Readonly<Record<string, Routing>>;
}

interface RcFile extends Routing {
    profile?: string;
    profiles: Record<string, Routing>;
}

const ROUTING_KEYS = ["workspaceId", "baseUrl", "region", "subdomain"] as const;
const KNOWN_RC_FILE_KEYS = ["workspaceId", "baseUrl", "region", "subdomain", "profile", "profiles"] as const;
const PROFILE_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

const SECRET_RC_FILE_KEY = /api[-_]?key|token|secret|password|credential/i;

function editDistance(left: string, right: string): number {
    let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
    for (let leftIndex = 0; leftIndex < left.length; leftIndex += 1) {
        const current = [leftIndex + 1];
        for (let rightIndex = 0; rightIndex < right.length; rightIndex += 1) {
            current.push(
                Math.min(
                    current[rightIndex]! + 1,
                    previous[rightIndex + 1]! + 1,
                    previous[rightIndex]! +
                        (left[leftIndex] === right[rightIndex] ? 0 : 1),
                ),
            );
        }
        previous = current;
    }
    return previous[right.length]!;
}

function nearestKey(input: string, known: readonly string[]): string {
    const distance = (candidate: string) => editDistance(input.toLowerCase(), candidate.toLowerCase());
    return known.reduce((nearest, candidate) => (distance(candidate) < distance(nearest) ? candidate : nearest));
}

function warnUnknownKeys(value: Record<string, unknown>, known: readonly string[]): void {
    for (const key of Object.keys(value)) {
        if (known.includes(key)) continue;
        process.stderr.write(
            `WARN clk115: ignoring unknown rc-file key ${JSON.stringify(key)}. Did you mean ${JSON.stringify(nearestKey(key, known))}?\n`,
        );
    }
}

function routed(flags: Routing, env: Routing, file: Routing): Routing {
    const named = firstPresent(flags.baseUrl, env.baseUrl, flags.region, env.region) !== undefined;
    const out: Routing = {};
    for (const key of ROUTING_KEYS) {
        const value = firstPresent(flags[key], env[key], named && key !== "workspaceId" ? undefined : file[key]);
        if (value !== undefined) out[key] = value;
    }
    return out;
}

function routingFlags({ workspace, baseUrl, region, subdomain }: GlobalFlags): Routing {
    return {
        ...(workspace !== undefined && { workspaceId: workspace }),
        ...(baseUrl !== undefined && { baseUrl }),
        ...(region !== undefined && { region }),
        ...(subdomain !== undefined && { subdomain }),
    };
}

function routingEnv(env: NodeJS.ProcessEnv): Routing {
    return {
        ...(env.CLOCKIFY_WORKSPACE_ID !== undefined && { workspaceId: env.CLOCKIFY_WORKSPACE_ID }),
        ...(env.CLOCKIFY_BASE_URL !== undefined && { baseUrl: env.CLOCKIFY_BASE_URL }),
        ...(env.CLOCKIFY_REGION !== undefined && { region: env.CLOCKIFY_REGION }),
        ...(env.CLOCKIFY_SUBDOMAIN !== undefined && { subdomain: env.CLOCKIFY_SUBDOMAIN }),
    };
}

export function selectedProfile(
    flags: GlobalFlags,
    current: string | undefined,
    env: NodeJS.ProcessEnv = process.env,
): string | undefined {
    return firstPresent(flags.profile, env.CLOCKIFY_PROFILE, current);
}

export function loadConfig(flags: GlobalFlags = {}, env: NodeJS.ProcessEnv = process.env): CliConfig {
    const file = loadRcFile(env);
    const apiKey = firstPresent(env.CLOCKIFY_API_KEY);
    if (flags.profile === undefined && apiKey !== undefined) {
        if (selectedProfile(flags, undefined, env) !== undefined) {
            throw new Error("CLOCKIFY_API_KEY and CLOCKIFY_PROFILE are both set; provide only one of them.");
        }
        return { apiKey, ...routed(routingFlags(flags), routingEnv(env), file) };
    }
    const profile = selectedProfile(flags, file.profile, env);
    if (profile === undefined) return routed(routingFlags(flags), routingEnv(env), file);
    const ambient = flags.profile === undefined ? routingEnv(env) : {};
    return { profile, ...routed(routingFlags(flags), ambient, requireProfile(file.profiles, profile)) };
}

export function requireProfile(profiles: Profiles["profiles"], name: string): Routing {
    if (Object.hasOwn(profiles, name)) return profiles[name]!;
    const known = Object.keys(profiles);
    throw new UsageError(
        `Unknown profile "${name}". ` +
            (known.length > 0 ? `Provide one of: ${known.join(", ")}.` : "Run `clk115 auth login` to create one."),
    );
}

export function loginConfig(profile: string, flags: GlobalFlags, profiles: Profiles["profiles"]): CliConfig {
    return { profile, ...routed(routingFlags(flags), {}, profiles[profile] ?? {}) };
}

export function loadProfiles(env: NodeJS.ProcessEnv = process.env): Profiles {
    const { profile, profiles } = loadRcFile(env);
    return { current: profile, profiles };
}

export function requireProfileName(name: string): string {
    if (!PROFILE_NAME.test(name)) {
        throw new UsageError(`"${name}" is not a profile name; provide letters, digits, - or _ (64 at most).`);
    }
    return name;
}

export function saveProfiles({ current, profiles }: Profiles, env: NodeJS.ProcessEnv = process.env): string {
    const path = rcFilePath(env);
    const { profile: _profile, profiles: _profiles, ...rest } = existsSync(path) ? readRcObject(path) : {};
    const next = {
        ...rest,
        ...(current !== undefined && { profile: current }),
        ...(Object.keys(profiles).length > 0 && { profiles }),
    };
    mkdirSync(dirname(path), { recursive: true });
    const target = existsSync(path) ? realpathSync(path) : path;
    const temporary = `${target}.${randomUUID()}.tmp`;
    try {
        writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600, flag: "wx" });
        renameSync(temporary, target);
    } finally {
        rmSync(temporary, { force: true });
    }
    return path;
}

export function saveProfile(name: string, routing: Routing): { current: string; previous: Routing | undefined } {
    const { current = name, profiles } = loadProfiles();
    saveProfiles({ current, profiles: { ...profiles, [name]: routing } });
    return { current, previous: Object.hasOwn(profiles, name) ? profiles[name] : undefined };
}

function firstPresent(...values: Array<string | undefined>): string | undefined {
    return values.find((value) => typeof value === "string" && value.trim().length > 0);
}

export function missingApiKey({ profile, ...route }: CliConfig): Error {
    const own = profile === undefined ? undefined : loadProfiles().profiles[profile];
    if (own !== undefined && (["baseUrl", "region", "subdomain"] as const).some((key) => own[key] !== route[key])) {
        return new Error(
            `Clockify API key not set: profile "${profile}" has no stored key for this host. The key of a profile works only with the route it was saved with. ` +
                "Leave out --base-url, --region and --subdomain and their variables, or set CLOCKIFY_API_KEY and leave out the profile.",
        );
    }
    return new Error(
        profile === undefined
            ? "Clockify API key not set. Set CLOCKIFY_API_KEY in the process environment, or run `clk115 auth login`."
            : `Clockify API key not set: profile "${profile}" has no stored key for this host. Run \`clk115 auth login --profile ${profile}\`.`,
    );
}

export function requireWorkspaceId(config: CliConfig): string {
    if (!config.workspaceId) {
        throw new Error(
            "Clockify workspace ID not set. Provide --workspace, set CLOCKIFY_WORKSPACE_ID, or add `workspaceId` to ~/.clockifyrc.json.",
        );
    }
    return config.workspaceId;
}

function rcFilePath(env: NodeJS.ProcessEnv): string {
    const root = firstPresent(env.CLOCKIFY_HOME) ?? homedir();
    const candidates = [join(root, "clockifyrc.json"), join(root, ".clockifyrc.json")] as const;
    return candidates.find((path) => existsSync(path)) ?? candidates[1];
}

function readRcObject(path: string): Record<string, unknown> {
    let parsed: unknown;
    try {
        parsed = JSON.parse(readFileSync(path, "utf8"));
    } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        throw new Error(`failed to read Clockify rc file ${path}: ${reason}`);
    }
    if (!isObject(parsed)) {
        throw new Error(
            `Clockify rc file ${path} must contain a JSON object such as {"workspaceId":"..."}; fix or remove the file`,
        );
    }
    return parsed;
}

function isObject(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

function refuseSecrets(value: Record<string, unknown>): void {
    const secretKeys = Object.keys(value).filter((key) => SECRET_RC_FILE_KEY.test(key));
    if (secretKeys.length > 0) {
        throw new Error(
            `rc-file secret detected: remove ${secretKeys.join(", ")} from the rc file and set CLOCKIFY_API_KEY in the process environment`,
        );
    }
}

function readRouting(value: Record<string, unknown>): Routing {
    const out: Routing = {};
    for (const key of ROUTING_KEYS) {
        const text = value[key];
        if (typeof text === "string") out[key] = text;
    }
    return out;
}

function readProfiles(value: unknown): Record<string, Routing> {
    if (value === undefined) return {};
    if (!isObject(value)) throw new Error("rc file: `profiles` must be an object of named profiles");
    const profiles: Record<string, Routing> = {};
    for (const [name, profile] of Object.entries(value)) {
        requireProfileName(name);
        if (!isObject(profile)) throw new Error(`rc file: profile "${name}" must be an object`);
        refuseSecrets(profile);
        warnUnknownKeys(profile, ROUTING_KEYS);
        profiles[name] = readRouting(profile);
    }
    return profiles;
}

function loadRcFile(env: NodeJS.ProcessEnv): RcFile {
    const path = rcFilePath(env);
    if (!existsSync(path)) return { profiles: {} };
    const parsed = readRcObject(path);
    refuseSecrets(parsed);
    warnUnknownKeys(parsed, KNOWN_RC_FILE_KEYS);
    return {
        ...readRouting(parsed),
        ...(typeof parsed.profile === "string" && parsed.profile !== "" && { profile: parsed.profile }),
        profiles: readProfiles(parsed.profiles),
    };
}
