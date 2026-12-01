import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface CliConfig {
    apiKey?: string;
    workspaceId?: string;
    baseUrl?: string;
    region?: string;
    subdomain?: string;
}

export interface GlobalFlags {
    workspace?: string;
    baseUrl?: string;
    region?: string;
    subdomain?: string;
}

const KNOWN_RC_FILE_KEYS = ["workspaceId", "baseUrl", "region", "subdomain"] as const;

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

function nearestRcFileKey(input: string): (typeof KNOWN_RC_FILE_KEYS)[number] {
    const normalized = input.toLowerCase();
    let nearest: (typeof KNOWN_RC_FILE_KEYS)[number] = KNOWN_RC_FILE_KEYS[0];
    let smallestDistance = editDistance(normalized, nearest.toLowerCase());
    for (const candidate of KNOWN_RC_FILE_KEYS.slice(1)) {
        const distance = editDistance(normalized, candidate.toLowerCase());
        if (distance < smallestDistance) {
            nearest = candidate;
            smallestDistance = distance;
        }
    }
    return nearest;
}

export function loadConfig(flags: GlobalFlags = {}, env: NodeJS.ProcessEnv = process.env): CliConfig {
    const file = loadRcFile(env);
    const apiKey = firstPresent(env.CLOCKIFY_API_KEY);
    const workspaceId = firstPresent(flags.workspace, env.CLOCKIFY_WORKSPACE_ID, file.workspaceId);
    const baseUrl = firstPresent(flags.baseUrl, env.CLOCKIFY_BASE_URL, file.baseUrl);
    const region = firstPresent(flags.region, env.CLOCKIFY_REGION, file.region);
    const subdomain = firstPresent(flags.subdomain, env.CLOCKIFY_SUBDOMAIN, file.subdomain);
    return {
        ...(apiKey !== undefined ? { apiKey } : {}),
        ...(workspaceId !== undefined ? { workspaceId } : {}),
        ...(baseUrl !== undefined ? { baseUrl } : {}),
        ...(region !== undefined ? { region } : {}),
        ...(subdomain !== undefined ? { subdomain } : {}),
    };
}

function firstPresent(...values: Array<string | undefined>): string | undefined {
    return values.find((value) => typeof value === "string" && value.trim().length > 0);
}

export function requireApiKey(config: CliConfig): string {
    if (!config.apiKey) {
        throw new Error(
            "Clockify API key not set. Set CLOCKIFY_API_KEY in the process environment.",
        );
    }
    return config.apiKey;
}

export function requireWorkspaceId(config: CliConfig): string {
    if (!config.workspaceId) {
        throw new Error(
            "Clockify workspace ID not set. Provide --workspace, set CLOCKIFY_WORKSPACE_ID, or add `workspaceId` to ~/.clockifyrc.json.",
        );
    }
    return config.workspaceId;
}

function loadRcFile(env: NodeJS.ProcessEnv): CliConfig {
    const root = firstPresent(env.CLOCKIFY_HOME) ?? homedir();
    const candidates = [join(root, "clockifyrc.json"), join(root, ".clockifyrc.json")];
    for (const path of candidates) {
        if (!existsSync(path)) {
            continue;
        }
        let parsed: unknown;
        try {
            parsed = JSON.parse(readFileSync(path, "utf8"));
        } catch (err) {
            const reason = err instanceof Error ? err.message : String(err);
            throw new Error(`failed to read Clockify rc file ${path}: ${reason}`);
        }
        if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
            throw new Error(
                `Clockify rc file ${path} must contain a JSON object such as {"workspaceId":"..."}; fix or remove the file`,
            );
        }
        const secretKeys = Object.keys(parsed).filter((key) => SECRET_RC_FILE_KEY.test(key));
        if (secretKeys.length > 0) {
            throw new Error(
                `legacy rc-file secret detected: remove ${secretKeys.join(", ")} from the rc file and set CLOCKIFY_API_KEY in the process environment`,
            );
        }
        for (const key of Object.keys(parsed)) {
            if ((KNOWN_RC_FILE_KEYS as readonly string[]).includes(key)) continue;
            const suggestion = nearestRcFileKey(key);
            process.stderr.write(
                `WARN clk115: ignoring unknown rc-file key ${JSON.stringify(key)}. Did you mean ${JSON.stringify(suggestion)}?\n`,
            );
        }
        const out: CliConfig = {};
        for (const key of KNOWN_RC_FILE_KEYS) {
            const value = (parsed as Record<string, unknown>)[key];
            if (typeof value === "string") out[key] = value;
        }
        return out;
    }
    return {};
}
