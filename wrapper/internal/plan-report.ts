import type { PlannedChange, ReconciliationItem, ReconciliationReport, WorkspacePlan } from "../plan.js";
import type { ClockifyApiClient } from "../src/index.js";
import { clientUpdate, projectUpdate, tagUpdate, taskUpdate, timeEntryUpdate } from "../updates.js";

import { inspectMutation, type PlanJournal } from "./plan-journal.js";
import { differences, entryOwner, locate, notShown, resourceOf, unechoed } from "./plan-readback.js";

type Json = Record<string, unknown>;

const updates = { timeEntries: timeEntryUpdate, projects: projectUpdate, clients: clientUpdate, tags: tagUpdate, tasks: taskUpdate };
const idField = { timeEntries: "timeEntryId", projects: "projectId", clients: "clientId", tags: "tagId", tasks: "taskId" } as const;

const nouns: Record<string, [string, string]> = {
    timeEntries: ["time entry", "time entries"], projects: ["project", "projects"], clients: ["client", "clients"],
    tags: ["tag", "tags"], tasks: ["task", "tasks"],
};
const rateFields = ["hourlyRate", "costRate"];

function noun(resource: string, count: number): string {
    const [one, many] = nouns[resource] ?? [resource, resource];
    return `${count} ${count === 1 ? one : many}`;
}

function list(parts: readonly string[]): string {
    if (parts.length <= 1) return parts.join("");
    return parts.slice(0, -1).join(", ") + " and " + parts.at(-1)!;
}

function touchesRates(item: PlannedChange): boolean {
    return item.kind === "update" && item.changed.some((key) => rateFields.includes(key.split(".")[0]!));
}

function label(item: PlannedChange): string {
    const body = (item.request.body ?? {}) as Json;
    const before = (item.before ?? {});
    const name = body.name ?? before.name ?? body.description ?? before.description;
    const id = item.request.path && Object.values(item.request.path).at(-1);
    return [typeof name === "string" && name ? JSON.stringify(name) : undefined, id && `(${id})`].filter(Boolean).join(" ");
}

function show(value: unknown): string {
    return value === undefined || value === null ? "none" : JSON.stringify(value);
}

/** One line per planned change, naming each changed field with its old and new value. */
export function describeItem(item: PlannedChange): string {
    const resource = resourceOf(item.change);
    const [one] = nouns[resource] ?? [resource];
    const what = `${one} ${label(item)}`.trim();
    switch (item.kind) {
        case "create": return `Create ${what}`;
        case "delete": return `Delete ${what}`;
        case "unchanged": return `Leave ${what} unchanged`;
        case "update": {
            const body = (item.request.body ?? {}) as Json;
            const old = updates[resource].previous(item.before, item.changed);
            const fields = item.changed.map((key) => `${key} ${show(old[key])} → ${show(body[key])}`);
            return `Update ${what}: ${fields.join("; ")}`;
        }
    }
}

/** The approval text, such as "This will create 40 projects and change 3 rates." */
export function planHeadline(items: readonly PlannedChange[]): string {
    const tally = new Map<string, number>();
    const bump = (key: string) => tally.set(key, (tally.get(key) ?? 0) + 1);
    let rates = 0;
    for (const item of items) {
        if (item.kind === "unchanged") continue;
        if (touchesRates(item)) {
            rates++;
            if (item.changed.every((key) => rateFields.includes(key.split(".")[0]!))) continue;
        }
        bump(`${item.kind}:${resourceOf(item.change)}`);
    }
    const verbs = { create: "create", update: "update", delete: "delete" } as const;
    const parts: string[] = [];
    for (const kind of ["create", "update", "delete"] as const) {
        const groups = [...tally].filter(([key]) => key.startsWith(kind + ":"));
        if (groups.length) parts.push(`${verbs[kind]} ${list(groups.map(([key, n]) => noun(key.slice(kind.length + 1), n)))}`);
        if (kind === "update" && rates) parts.push(`change ${rates} ${rates === 1 ? "rate" : "rates"}`);
    }
    return parts.length ? `This will ${list(parts)}.` : "This will change nothing.";
}

function desiredOf(item: PlannedChange): Json | null {
    if (item.kind === "delete") return null;
    const body = (item.request.body ?? {}) as Json;
    if (item.kind === "create") return body;
    return Object.fromEntries(Object.entries((item.change.patch ?? {})).map(([key, value]) => [key, body[key] ?? value]));
}

/** Compare desired, journaled and observed state for every item. Sends reads only. */
export async function reconcilePlan(
    client: ClockifyApiClient, workspaceId: string, plan: WorkspacePlan, journal: PlanJournal, userId?: string,
): Promise<ReconciliationReport> {
    const items: ReconciliationItem[] = [];
    const records = [];
    for (const item of plan.items) records.push(await inspectMutation(journal, item.journalKey, item.fingerprint));
    const entryOwnerId = entryOwner(client, userId);
    const owners = new Map<string, number>();
    for (const [index, item] of plan.items.entries()) {
        const id = item.kind === "create" ? records[index]?.entityId : undefined;
        if (id) owners.set(id, (owners.get(id) ?? 0) + 1);
    }
    for (const [index, item] of plan.items.entries()) {
        const record = records[index];
        const resource = resourceOf(item.change);
        const desired = desiredOf(item);
        const applied = { state: record?.state ?? "none", ...(record?.entityId && { entityId: record.entityId }) } as const;
        const path = item.kind === "create"
            ? record?.entityId && { ...(item.request.path ?? {}), [idField[resource]]: record.entityId }
            : item.request.path;
        const read = path ? await locate(client, workspaceId, entryOwnerId, resource, path, item.before ?? null)
            : undefined;
        const observed: ReconciliationItem["observed"] = !read ? { status: "unidentified" }
            : read.status === "found" ? { status: "present", value: read.value }
            : read.status === "absent" ? { status: "absent" } : { status: "unreadable", reason: read.reason };
        let differing: string[] = [];
        let verdict: ReconciliationItem["verdict"];
        const settled = record?.state === "committed";
        const unresolved = record?.state === "pending" || record?.state === "reconcile";
        if (observed.status === "unreadable") verdict = "unknown";
        else if (item.kind === "delete") {
            verdict = observed.status === "absent" ? "match" : unresolved ? "unknown" : settled ? "drift" : "not-applied";
        } else if (observed.status === "present") {
            differing = item.kind === "create"
                ? differences(desired!, observed.value)
                : notShown(item, observed.value, settled);
            verdict = differing.length === 0 ? "match" : unresolved ? "unknown" : settled ? "drift" : "not-applied";
        } else {
            verdict = unresolved ? "unknown" : settled ? "missing" : item.kind === "create" ? "not-applied" : "missing";
        }
        const shared = item.kind === "create" && record?.entityId !== undefined && (owners.get(record.entityId) ?? 0) > 1;
        if (shared) verdict = "unknown";
        const unverified = item.kind === "create" && observed.status === "present"
            ? Object.keys(desired!).filter((key) => unechoed.has(key) && desired![key] !== undefined)
            : [];
        items.push({
            key: item.change.key, action: item.change.action, kind: item.kind, desired, applied, observed, verdict,
            ...(differing.length && { differences: differing }),
            ...(unverified.length && { unverified }),
            ...(shared && { reason: "Another create in this plan resolved to the same record." }),
        });
    }
    const count = (verdict: ReconciliationItem["verdict"]) => items.filter((item) => item.verdict === verdict).length;
    const counts = {
        match: count("match"), drift: count("drift"), missing: count("missing"),
        notApplied: count("not-applied"), unknown: count("unknown"),
    };
    return { planId: plan.id, converged: counts.match === items.length, counts, items };
}
