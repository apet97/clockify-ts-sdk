// Every write in the recordings, with the facts that the write guard would have about it.
import { readFileSync, readdirSync } from "node:fs";

import { decideWrite, workspacePlanFacts, type WriteVerdict } from "../index.js";
import { operations, type Operation, type OperationInput } from "../operations.js";

type Fields = Record<string, unknown>;

interface Row {
    readonly method?: string;
    readonly path?: string;
    readonly status?: number;
    readonly role?: string;
    readonly actor?: string;
    readonly plan?: string;
    readonly credential?: string;
    /** In a sweep the label of the settings, in a recording of a changed setting "baseline" before the change. */
    readonly settings?: string;
    readonly snapshot?: string;
    readonly setting?: Fields;
    readonly label?: string;
    readonly body?: unknown;
    readonly request?: { readonly path?: string; readonly pathParams?: Fields; readonly query?: Fields; readonly body?: unknown };
    readonly response?: unknown;
}

interface Recording {
    readonly rows?: readonly Row[];
    readonly recordedAt?: string;
    readonly label?: string;
    readonly settings?: Record<string, Fields>;
    readonly snapshots?: Record<string, Fields>;
    readonly snapshot?: { readonly settings?: Fields };
    readonly workspace?: { readonly features?: readonly string[] };
    readonly context?: { readonly role?: string; readonly plan?: string; readonly workspaceSettings?: Fields; readonly baseline?: Fields; readonly features?: readonly string[]; readonly callers?: Readonly<Record<string, string>> };
}

export interface RecordedWrite {
    /** The recording and its row, such as recordings/live-settings-lock.json#/rows/70. */
    readonly source: string;
    readonly operation: Operation;
    readonly role: string | undefined;
    readonly status: number;
    /** What the guard says about this write. */
    readonly verdict: WriteVerdict;
}

const evidence = new URL("../../spec/evidence/", import.meta.url);
const read = (file: string) => JSON.parse(readFileSync(new URL(file, evidence), "utf8")) as Recording;
const fields = (value: unknown): Fields => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Fields : {};
const roles = new Set(["owner", "admin", "project_manager", "team_manager", "member"]);

/** The settings with changes written by path, such as { "timeOff.active": false }. */
function changed(settings: Fields, changes: Fields = {}): Fields {
    return Object.entries(changes).reduce((current, [path, value]) => {
        const [key = "", ...rest] = path.split(".");
        return { ...current, [key]: rest.length ? changed(fields(current[key]), { [rest.join(".")]: value }) : value };
    }, settings);
}

/** "forceTasks=true+whoCanCreateTags" as changes. A bare word names a permission that no setting shows. */
function labelled(label = ""): Fields {
    return Object.fromEntries(label.split("+").filter((part) => part.includes("=")).map((part) => {
        const [key = "", value = ""] = part.split("=");
        return [key, value === "true" ? true : value === "false" ? false : value];
    }));
}

/** Most recordings come from the developer workspace. One that names no settings has these. */
const developer = read("role-rows/settings-baseline.json").snapshot?.settings ?? {};

function settingsOf(recording: Recording, row: Row): Fields {
    const base = recording.settings?.[row.settings ?? ""] ?? recording.snapshots?.[row.snapshot ?? ""] ??
        recording.context?.workspaceSettings ?? recording.snapshot?.settings ?? recording.settings?.before ?? developer;
    const workspace = Object.keys(fields(base.workspaceSettings)).length ? fields(base.workspaceSettings) : base;
    const before = row.settings === "baseline" ? recording.context?.baseline : undefined;
    return [before, row.setting, labelled(row.label ?? recording.label)].reduce<Fields>((settings, changes) => changed(settings, changes), workspace);
}

const found = new Map<string, Operation | undefined>();
/** The operation of a recorded path: a template, a path with IDs, or one relative to the workspace. */
function operationOf(method: string, recorded: string): Operation | undefined {
    const key = method + " " + recorded;
    if (found.has(key)) return found.get(key);
    let path = recorded.split("?")[0]!.replace(/^\/(?:api\/)?v1(?=\/)/, "").replace(/^\/reports(?=\/)/, "");
    if (!/^\/(?:workspaces|user|file|shared-reports|addons)(?:\/|$)/.test(path)) path = "/workspaces/{workspaceId}" + path;
    const parts = path.split("/");
    let best: Operation | undefined, most = -1;
    for (const operation of operations().values()) {
        const template = operation.path.split("/");
        if (operation.method !== method || template.length !== parts.length) continue;
        if (!template.every((part, index) => part.startsWith("{") || part === parts[index])) continue;
        const literal = template.filter((part) => !part.startsWith("{")).length;
        if (literal > most) [best, most] = [operation, literal];
    }
    found.set(key, best);
    return best;
}

/** Every write of the recordings that Clockify accepted or refused for a permission (401 or 403), judged by the guard. */
export function* recordedWrites(): Generator<RecordedWrite> {
    const files = ["cassettes/elevation/", "recordings/", "role-rows/"].flatMap((folder) =>
        readdirSync(new URL(folder, evidence)).filter((name) => name.endsWith(".json")).sort().map((name) => folder + name));
    for (const file of [...files, "plan-free-20261222.json"]) {
        const recording = read(file), { context } = recording;
        if (!Array.isArray(recording.rows)) continue;
        /** The start of each time entry that an earlier row created or changed. */
        const starts = new Map<unknown, unknown>();
        for (const [index, row] of (recording.rows as readonly Row[]).entries()) {
            const { method, path, status, request } = row;
            const stored = fields(row.response), start = fields(stored.timeInterval).start;
            const timeEntryId = request?.pathParams?.timeEntryId ?? /\/time-entries\/([^/?]+)/.exec(request?.path ?? "")?.[1];
            const storedStart = starts.get(timeEntryId);
            if (start !== undefined) starts.set(stored.id, start);
            if (typeof path !== "string" || typeof method !== "string" || method === "GET" || typeof status !== "number") continue;
            if (!(status >= 200 && status < 300) && status !== 401 && status !== 403) continue;
            const operation = operationOf(method.toUpperCase(), path);
            if (!operation || operation.effect === "read") continue;
            const settings = settingsOf(recording, row), named = row.role ?? row.actor ?? context?.role;
            // An add-on's token has rights of its own, and the guard judges no caller with two roles.
            const role = roles.has(named ?? "") && (row.credential ?? "API key") === "API key" ? named : undefined, userId = context?.callers?.[role ?? ""];
            const body = request?.body ?? row.body;
            const verdict = decideWrite(operation.name, { path: { timeEntryId }, query: request?.query ?? {}, body } as OperationInput, {
                plan: workspacePlanFacts({
                    featureSubscriptionType: row.plan ?? context?.plan ?? null, workspaceSettings: settings,
                    features: recording.workspace?.features ?? context?.features ?? null,
                } as Parameters<typeof workspacePlanFacts>[0]),
                caller: role === undefined ? undefined : { role, settings, ...(userId !== undefined && { userId }) },
                customFields: [], storedStart, now: Date.parse(recording.recordedAt ?? "") || Date.parse("2026-12-20T12:00:00Z"),
            });
            yield { source: `${file}#/rows/${index}`, operation, role, status, verdict };
        }
    }
}
