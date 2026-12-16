import { setTimeout as wait } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";

import { operations } from "@apet97/clockify115-sdk/operations";

import { identifyAll } from "./capability-sweep.mjs";
import { allRoles, confirmSettings, runElevation, standardRoles, verifyActorRole } from "./elevation.mjs";

export const isId = (value) => typeof value === "string" && /^[a-f0-9]{24}$/.test(value);
const refusals = [400, 403, 404, 409, 422];
export const isPaymentId = (value) => typeof value === "string" && /^[a-zA-Z0-9]{24}$/.test(value);

/** `--name value` for `values`, `--name` for `flags`. Anything else is an error. */
export function parseFlags(args, { values = [], flags = [] }) {
    const result = {};
    for (let i = 0; i < args.length; i++) {
        const name = args[i].startsWith("--") ? args[i].slice(2) : "";
        if (Object.hasOwn(result, name) || (!values.includes(name) && !flags.includes(name))) throw new Error("invalid_probe_arguments");
        if (flags.includes(name)) result[name] = true;
        else {
            const value = args[++i];
            if (!value || value.startsWith("--")) throw new Error("invalid_probe_arguments");
            result[name] = value;
        }
    }
    return result;
}

/** The owner always takes part, because it creates and removes the fixtures. */
export function parseRoles(text, fallback = standardRoles) {
    const roles = text === undefined ? [...fallback] : text.split(",");
    if (!roles.includes("owner") || new Set(roles).size !== roles.length ||
        roles.some((role) => !allRoles.includes(role))) throw new Error("invalid_probe_roles");
    return roles;
}

export const seconds = (instant) => new Date(instant).toISOString().slice(0, 19) + "Z";
export const slug = (role) => role.replace(/[_+]/g, "-");

export async function runProbe(name, probe, options) {
    const writer = createWriter();
    await runElevation("capabilities", "sweep-" + name, async (ctx) => {
        const result = await probe(ctx, writer, options);
        console.info(name, "observations", result);
        if (result.skipped?.length) process.exitCode = 1;
    }, { beforeRequest: writer.beforeRequest, roles: options.roles, allowNonTagWebhooks: true });
}

export function createWriter() {
    let pending, allowed = new Set();
    const href = (url) => url.origin + url.pathname + "?" + [...url.searchParams].map((pair) => JSON.stringify(pair)).sort().join("&");
    function beforeRequest({ role, op, url, dataSent }) {
        const grant = pending;
        pending = undefined;
        if (op.name === "invoiceSettings.update" && ["owner", "admin"].includes(role)) throw new Error("irreversible_settings_write");
        if (!grant) {
            if (op.name === "invoicePayments.delete") throw new Error("unexpected_write");
            if (op.effect === "read" || allowed.has(op.name)) return;
            throw new Error("unplanned_write");
        }
        if (grant.role !== role || grant.name !== op.name || grant.href !== href(url) ||
            !isDeepStrictEqual(grant.body, dataSent)) throw new Error("unexpected_write");
    }
    async function send({ clients, workspaceId }, role, name, input = {}, wire = undefined) {
        const op = operations().get(name);
        const [resource, method] = name.split(".");
        if (pending || !op?.path.startsWith("/workspaces/{workspaceId}")) throw new Error("invalid_write_target");
        const args = { ...input };
        const path = op.path.replace(/\{(\w+)\}/g, (_, key) => {
            const value = key === "workspaceId" ? workspaceId : args[key];
            const types = { approvalRequestId: "approvals.submitWithType", type: "approvals.submitForUserWithType" };
            const line = key === "order" && name === "invoiceItems.delete" && Number.isSafeInteger(value) && value > 0;
            const payment = key === "paymentId" && name === "invoicePayments.delete" && isPaymentId(value);
            if (!line && !payment && !isId(value) && !(types[key] === name && /^[A-Z_]+$/.test(value))) throw new Error("invalid_write_target");
            if (key !== "workspaceId") delete args[key];
            return value;
        });
        const url = new URL(op.server + path);
        for (const key of Object.keys(op.input?.properties?.query?.properties ?? {})) {
            if (!Object.hasOwn(args, key)) continue;
            for (const value of [args[key]].flat()) url.searchParams.append(key, String(value));
            delete args[key];
        }
        const body = args.body ?? (Object.keys(args).length ? args : undefined);
        if (name === "invoicePayments.delete" && (body !== undefined || wire !== undefined)) throw new Error("unexpected_write");
        if (op.effect !== "read") pending = { role, name, href: href(url), body: structuredClone(wire ?? body) };
        try {
            const data = await clients[role].workspace(workspaceId)[resource][method](input);
            if (pending) throw new Error("missing_write_check");
            return data;
        } finally {
            pending = undefined;
        }
    }
    async function during(names, execute) {
        allowed = new Set(names);
        try {
            return await execute();
        } finally {
            allowed = new Set();
        }
    }
    return { beforeRequest, send, during };
}

const identityWrites = ["projects.create", "projects.update", "projects.delete", "tasks.create", "tags.create",
    "tags.delete", "timeEntries.create", "timeEntries.delete"];

/** Match each key to one roster entry with exactly the role it claims. */
export function identifyRoles(ctx, writer, roles, confirm = verifyActorRole) {
    return writer.during(identityWrites, () => identifyAll(ctx, ctx.clients.owner.workspace(ctx.workspaceId), { roles, confirm }));
}

export function createAttempts(ctx, writer) {
    const rows = [];
    async function attempt(role, name, entity, input, wire) {
        const before = ctx.calls();
        ctx.mark("part3-attempt", { entity });
        let data, refusal;
        try {
            data = await writer.send(ctx, role, name, input, wire);
        } catch (error) {
            if (!refusals.includes(error?.statusCode)) throw error;
            refusal = error.statusCode;
        }
        const row = ctx.last();
        if (ctx.calls() !== before + 1 || row.role !== role || row.operationId !== operations().get(name).operationId ||
            (refusal ? row.status !== refusal : row.status < 200 || row.status >= 300)) throw new Error("operation_mismatch");
        rows.push(row);
        ctx.mark("part3-setup");
        return { ok: !refusal, status: row.status, data, row };
    }
    function promote() {
        for (const row of rows) row.case = "probe";
        const count = (check) => rows.filter(check).length;
        return { probes: rows.length, supported: count((r) => r.status < 300), restricted: count((r) => r.status === 403),
            unknown: count((r) => r.status >= 300 && r.status !== 403) };
    }
    return { attempt, promote };
}

/** Repeat only a read, and only until it shows the expected state. */
export async function eventually(read, matches, reason, delays = [0, 750, 2000, 4000]) {
    for (const delay of delays) {
        if (delay) await wait(delay);
        const value = await read();
        if (matches(value)) return value;
    }
    throw new Error(reason);
}

export const fixtureEvents = /^(?!APPROVAL_REQUEST)/;

/** Listeners receive real deliveries. Stop before firing one we didn't make. */
export async function checkListeners(ctx, fires = fixtureEvents) {
    ctx.mark("sweep-hook-inventory");
    const current = await ctx.clients.owner.workspace(ctx.workspaceId).webhooks.list();
    if (current.webhooks.length) throw new Error("nonempty_hook_inventory");
    const events = ctx.baselineEvents?.() ?? [];
    console.info("Existing listeners", events.join(",") || "none");
    if (events.some((event) => fires.test(event))) throw new Error("existing_listener_would_fire");
}

export async function closeSettings(ctx) {
    ctx.mark("sweep-settings-check");
    confirmSettings(ctx, await ctx.clients.owner.workspace(ctx.workspaceId).workspaces.get());
    ctx.last().observed = "settings-unchanged";
}

/** Nothing with this run's prefix may remain. Keep no record contents. */
export async function checkLeftovers(ctx, userIds = []) {
    const { clients, workspaceId, prefix, mark, last } = ctx;
    const owner = clients.owner.workspace(workspaceId);
    const page = { name: prefix, "page-size": 200 };
    const reads = [
        ...["projects", "clients", "tags"].flatMap((name) => [false, true].map((archived) => () => owner[name].list({ ...page, archived }))),
        () => owner.customFields.listForWorkspace(page), () => owner.userGroups.list(page),
        ...userIds.map((userId) => () => owner.timeEntries.listForUser({ userId, description: prefix, "page-size": 200 })),
        ...(ctx.workspace.workspaceSettings.timeOff?.active === false ? [] : [() => owner.timeOffPolicies.list({ ...page, status: "ALL" })]),
        async () => (await owner.webhooks.list()).webhooks,
    ];
    for (const read of reads) {
        await eventually(async () => {
            mark("leftover-inventory");
            const items = await read();
            last().response = null;
            if (!Array.isArray(items) || last().lastPage === false) throw new Error("incomplete_leftover_inventory");
            return items;
        }, (items) => !items.length, "leftover_test_fixture");
        last().observed = "no-prefix-matches";
    }
}

/** Accept only a record that this run made. */
export function createClaims(ctx, users) {
    const issued = new Set([ctx.workspaceId, ...users.map((user) => user.id)]);
    return (record, expected) => {
        if (!isId(record?.id) || issued.has(record.id) || Object.entries({ workspaceId: ctx.workspaceId, ...expected })
            .some(([key, value]) => record[key] !== value)) throw new Error("unconfirmed_fixture");
        issued.add(record.id);
        return record.id;
    };
}
