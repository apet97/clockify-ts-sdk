// Run --setup --kiosk-off [--number|--link|--checkbox|--single|--multiple] once.
// Use its receipt for --inspect, --measure RECEIPT --kiosk-off [--project]
// [--optional [--supplied]], and --cleanup. For the four new types an explicit
// --setup --optional creates an optional control without attempting to enable it.
// --optional and --required with the receipt and --kiosk-off change only the test field.
// --measure RECEIPT --kiosk-off --stop-only [--project] [--optional] starts
// and immediately attempts to stop each actor's own fresh timer.
// Kiosk is a separate UI observation. This script never changes that setting.
import { createHash } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { clockifyErrorDetail } from "@apet97/clockify115-sdk/errors";
import { operations } from "@apet97/clockify115-sdk/operations";
import { runningEntryOf } from "@apet97/clockify115-sdk/timer";

import { confirmSettings, failRun, roleNames, runElevation } from "./elevation.mjs";
import { identify } from "./elevation-entities.mjs";

const id = (value) => typeof value === "string" && /^[0-9a-f]{24}$/.test(value);
const digest = (...parts) => createHash("sha256").update(JSON.stringify(parts)).digest("base64url").slice(0, 22);
const fieldTypes = {
    txt: "TXT", number: "NUMBER", link: "LINK", checkbox: "CHECKBOX",
    single: "DROPDOWN_SINGLE", multiple: "DROPDOWN_MULTIPLE",
};
const receiptPattern = /^(zz-sdk-test-\d{17}-entry-(txt|number|link|checkbox|single|multiple))(?:\.[a-zA-Z0-9_-]{22}){5}$/;
const choices = ["zz-sdk-test-alpha", "zz-sdk-test-beta"];
const dropdown = (type) => type === "DROPDOWN_SINGLE" || type === "DROPDOWN_MULTIPLE";
const assigned = { owner: "WORKSPACE_OWN", team_manager: "TEAM_MANAGER", project_manager: "PROJECT_MANAGER" };
const fields = { "entity-type": ["TIMEENTRY"], page: 1, "page-size": 200 };
const users = { "include-roles": true, "page-size": 200 };
const interval = { start: "2026-11-17T10:05:00Z", end: "2026-11-17T10:06:00Z" };
const operationsAllowed = new Set([
    "workspaces.get", "users.list", "customFields.listForWorkspace", "customFields.createForWorkspace",
    "customFields.updateForWorkspace", "customFields.deleteForWorkspace", "customFields.listForProject",
    "timeEntries.listInProgress", "timeEntries.listForUser", "timeEntries.createForUser", "timeEntries.create",
    "timeEntries.get", "timeEntries.delete", "projects.create", "projects.get", "projects.update", "projects.delete", "projects.list",
]);

export function entryFieldOptions(args) {
    const [mode, ...rest] = args;
    const receipt = mode === "--setup" ? undefined : rest.shift();
    const match = receiptPattern.exec(receipt);
    const flags = Object.keys(fieldTypes).filter((key) => key !== "txt").map((key) => "--" + key);
    const types = rest.filter((item) => flags.includes(item));
    const type = fieldTypes[match?.[2] ?? types[0]?.slice(2) ?? "txt"];
    const optional = rest.includes("--optional");
    const stopOnly = rest.includes("--stop-only");
    const allowed = mode === "--setup" ? ["--kiosk-off", ...flags, "--optional"] :
        mode === "--measure" ? ["--kiosk-off", "--project", "--optional", "--supplied", "--stop-only", "--unchecked-only", "--verify"] :
            ["--optional", "--required"].includes(mode) ? ["--kiosk-off"] : [];
    if (!["--setup", "--inspect", "--measure", "--cleanup", "--optional", "--required"].includes(mode) ||
        (mode !== "--setup" && !match) || new Set(rest).size !== rest.length || rest.some((item) => !allowed.includes(item)) ||
        types.length > 1 || (mode === "--setup" && optional && ["TXT", "NUMBER"].includes(type)) ||
        (rest.includes("--supplied") && (!optional || stopOnly)) ||
        (rest.includes("--unchecked-only") && (stopOnly || type !== "CHECKBOX" || rest.includes("--supplied"))) ||
        (allowed.length && !rest.includes("--kiosk-off"))) throw new Error("invalid_entry_field_arguments");
    return { mode, receipt, type, withProject: rest.includes("--project"), verify: rest.includes("--verify"),
        optional, supplied: rest.includes("--supplied"), stopOnly, uncheckedOnly: rest.includes("--unchecked-only") };
}

// Only a dropdown receives choices. Never carry defaults or external
// associations from a response into a create or update request.
function fieldBody(name, type, required) {
    return { name, type, status: "VISIBLE", required, onlyAdminCanEdit: false,
        ...(dropdown(type) && { allowedValues: [...choices] }) };
}

function checkConfiguration(field) {
    if (field.description || field.placeholder) throw new Error("entry_field_changed");
    // The checkbox without an explicit default came back with a boolean false
    // (capabilities-checkbox-default-20261213072928172). Reject every other default.
    // A subsequent update returned no default (capabilities-checkbox-default-20261213073015614).
    const unexpected = field.workspaceDefaultValue != null &&
        (field.type !== "CHECKBOX" || field.required || field.workspaceDefaultValue !== false);
    if (unexpected || field.defaultValue != null ||
        !isDeepStrictEqual(field.projectDefaultValues ?? [], [])) throw new Error("entry_field_unexpected_default");
    if (!isDeepStrictEqual(field.allowedValues ?? [], dropdown(field.type) ? choices : [])) {
        throw new Error("entry_field_unexpected_choices");
    }
    if (["memberships", "userIds", "userGroupIds", "projectIds"].some((key) => !isDeepStrictEqual(field[key] ?? [], []))) {
        throw new Error("entry_field_unexpected_assignments");
    }
}

// Bind the exact field and four test actors between commands without writing
// an ID file or hashing credentials. A role alone is ambiguous on this roster.
function makeReceipt(workspaceId, field, actors) {
    const proof = digest(workspaceId, field.id, field.name);
    return [field.name, proof, ...roleNames.map((role) => digest(proof, role, actors.get(role)))].join(".");
}

function verifyActors(roster, receipt) {
    const [, proof, ...expected] = receipt.split(".");
    const actors = new Map();
    for (const [index, role] of roleNames.entries()) {
        const matches = roster.filter((user) => id(user.id) && digest(proof, role, user.id) === expected[index]);
        const user = matches[0];
        if (matches.length !== 1 || user.status !== "ACTIVE" || !Array.isArray(user.roles) ||
            (role === "member" ? user.roles.length : !user.roles.some((row) => row.role === assigned[role]))) {
            throw new Error("entry_field_actor_changed");
        }
        actors.set(role, user.id);
    }
    if (new Set(actors.values()).size !== 4) throw new Error("duplicate_entry_field_actor");
    return actors;
}

// Only the selected operation, path, query and serialized body can consume a
// pending request. A retry or a write outside a measured fixture is rejected.
export function createEntryFieldProbe(args) {
    const options = entryFieldOptions(args);
    let pending;
    let started = false;
    function beforeRequest({ role, op, url, dataSent }) {
        if (!started && role === "owner" && op.name === "workspaces.get" && op.method === "GET" &&
            !url.search && dataSent === undefined) return;
        const expected = pending;
        pending = undefined;
        url.searchParams.sort();
        if (!expected || expected.role !== role || expected.action !== op.name || expected.method !== op.method || expected.url !== url.href ||
            !isDeepStrictEqual(expected.body, dataSent)) throw new Error("unexpected_entry_field_request");
    }

    async function execute(ctx) {
        if (started) throw new Error("entry_field_probe_reused");
        started = true;
        async function send(role, action, input = {}) {
            const stopOperation = options.stopOnly && ["timeEntries.updateForUser", "webhooks.list"].includes(action);
            if (pending || !(operationsAllowed.has(action) || stopOperation) || !roleNames.includes(role)) {
                throw new Error("unapproved_entry_field_action");
            }
            const op = operations().get(action);
            const body = { ...input, workspaceId: ctx.workspaceId };
            const path = op.path.replace(/\{(\w+)\}/g, (_, key) => {
                const value = body[key];
                if (!id(value)) throw new Error("invalid_entry_field_id");
                delete body[key];
                return value;
            });
            const url = new URL(op.server + path);
            for (const key of Object.keys(op.input.properties.query?.properties ?? {})) {
                if (!Object.hasOwn(body, key)) continue;
                for (const value of [body[key]].flat()) url.searchParams.append(key, String(value));
                delete body[key];
            }
            url.searchParams.sort();
            pending = { role, action, method: op.method, url: url.href, body: op.input.properties.body ? structuredClone(body) : undefined };
            const [resource, method] = action.split(".");
            const before = ctx.calls();
            try {
                const value = await ctx.clients[role].workspace(ctx.workspaceId)[resource][method](input);
                if (pending || ctx.calls() !== before + 1 || ctx.last().operationId !== op.operationId || ctx.last().role !== role) {
                    throw new Error("unconfirmed_entry_field_request");
                }
                return value;
            } finally {
                pending = undefined;
            }
        }
        return probe(ctx, options, send);
    }
    return { execute, beforeRequest, options };
}

async function probe(ctx, { mode, type, receipt, withProject, verify, optional, supplied, uncheckedOnly, stopOnly }, send) {
    const { workspaceId, workspace, prefix, mark, last } = ctx;
    if (!id(workspaceId) || workspace.id !== workspaceId || workspace.featureSubscriptionType !== "TRIAL" ||
        !/^zz-sdk-test-\d{17}-$/.test(prefix)) throw new Error("invalid_entry_field_scope");
    const settings = workspace.workspaceSettings;
    if (["--setup", "--measure", "--optional", "--required"].includes(mode) && (settings.lockTimeEntries !== null || settings.automaticLock !== null ||
        ["forceDescription", "forceProjects", "forceTasks", "forceTags"].some((key) => settings[key] !== false))) {
        throw new Error("entry_field_baseline_required");
    }
    const name = receipt?.split(".")[0] ?? prefix + "entry-" + Object.keys(fieldTypes).find((key) => fieldTypes[key] === type);
    const owner = (action, input) => send("owner", action, input);
    async function list(action, input) {
        const rows = await owner(action, input);
        if (!Array.isArray(rows) || rows.length >= 200 || last().lastPage === false) throw new Error("incomplete_entry_field_list");
        return rows;
    }
    async function inventory() {
        mark("entry-field-inventory");
        const rows = await list("customFields.listForWorkspace", fields);
        if (new Set(rows.map((row) => row.id)).size !== rows.length ||
            rows.some((row) => !id(row.id) || row.workspaceId !== workspaceId || row.entityType !== "TIMEENTRY" ||
            (row.required !== false && row.name !== name)) || rows.filter((row) => row.name === name).length > 1) {
            throw new Error("unexpected_entry_fields");
        }
        return rows;
    }
    function verifyField(field, expectedId) {
        if (!id(field?.id) || field.id !== expectedId || field.workspaceId !== workspaceId || field.name !== name ||
            field.entityType !== "TIMEENTRY" || field.type !== type || field.status !== "VISIBLE" ||
            typeof field.required !== "boolean" || field.onlyAdminCanEdit !== false) throw new Error("unverified_entry_field");
        checkConfiguration(field);
        return field;
    }
    async function readField(expectedId) {
        const rows = await inventory();
        if (!isDeepStrictEqual(rows.filter((row) => row.id !== expectedId), initial.filter((row) => row.id !== expectedId))) {
            throw new Error("entry_field_inventory_changed");
        }
        return verifyField(rows.find((row) => row.name === name), expectedId);
    }
    async function idle() {
        mark("entry-field-timer-check");
        if ((await list("timeEntries.listInProgress", { "page-size": 200 })).length ||
            (stopOnly && last().lastPage !== true)) throw new Error("active_timer");
    }
    async function roster() {
        mark("entry-field-roster");
        return list("users.list", users);
    }
    async function stable() {
        mark("entry-field-settings-check");
        confirmSettings(ctx, await owner("workspaces.get"));
    }
    const initial = await inventory();
    await idle();
    if (mode === "--setup") {
        if (initial.some((row) => row.name === name)) throw new Error("entry_field_exists");
        // Reuse the four verified self-entry checks before setting any field required.
        const clients = Object.fromEntries(roleNames.map((role) => [role, { workspace: () => ({
            timeEntries: { create: (body) => send(role, "timeEntries.create", body) },
        }) }]));
        const actors = await identify({ ...ctx, clients }, {
            users: { list: roster }, timeEntries: { delete: (path) => owner("timeEntries.delete", path) },
        });
        await idle();
        if (!isDeepStrictEqual(initial, await inventory())) throw new Error("entry_field_inventory_changed");
        mark("entry-field-setup", { observed: "ui-kiosk-off" });
        const body = fieldBody(name, type, !optional);
        const created = await owner("customFields.createForWorkspace", { ...body, entityType: "TIMEENTRY" });
        const fieldId = created?.id;
        if (last().status !== 201 || !id(fieldId) || created.workspaceId !== workspaceId || created.name !== name ||
            initial.some((row) => row.id === fieldId) || [workspaceId, ...actors.values()].includes(fieldId)) {
            throw new Error("unverified_entry_field_creation");
        }
        const ticket = makeReceipt(workspaceId, created, actors);
        // Make recovery possible even if readback or the guarded update fails.
        console.info("Entry field receipt", ticket);
        verifyField(created, fieldId);
        let field = await readField(fieldId);
        if (field.required !== created.required) throw new Error("entry_field_requirement_changed");
        if (optional && field.required) throw new Error("entry_field_not_optional");
        if (!optional && !field.required) {
            mark("entry-field-enable");
            try {
                const updated = await owner("customFields.updateForWorkspace", { customFieldId: fieldId, ...body });
                if (updated != null) verifyField(updated, fieldId);
            } catch (error) {
                if (![400, 403, 422].includes(error?.statusCode) || last().status !== error.statusCode) throw error;
            }
            field = await readField(fieldId);
        }
        await stable();
        return { receipt: ticket, required: field.required };
    }

    const field = initial.find((row) => row.name === name);
    if (!field || digest(workspaceId, field.id, name) !== receipt.split(".")[1]) throw new Error("entry_field_receipt_mismatch");
    verifyField(field, field.id);
    if (mode === "--cleanup") {
        mark("entry-field-cleanup");
        await owner("customFields.deleteForWorkspace", { customFieldId: field.id });
        const expected = initial.filter((row) => row.id !== field.id);
        for (const delay of [0, 500, 1500, 3000]) {
            if (delay) await wait(delay);
            const remaining = await inventory();
            if (isDeepStrictEqual(remaining, expected)) return { removed: true };
            if (!isDeepStrictEqual(remaining, initial)) break;
        }
        throw new Error("entry_field_cleanup_failed");
    }
    const actors = verifyActors(await roster(), receipt);
    if (mode === "--inspect") return { required: field.required, visible: true, identitiesConfirmed: actors.size };
    if (mode === "--optional" || mode === "--required") {
        const required = mode === "--required";
        await idle();
        const current = await readField(field.id);
        if (!isDeepStrictEqual(field, current)) throw new Error("entry_field_changed");
        if (current.required !== required) {
            mark("entry-field-toggle", { observed: "ui-kiosk-off" });
            const result = await owner("customFields.updateForWorkspace", {
                customFieldId: field.id, ...fieldBody(name, type, required),
            });
            if (result != null) verifyField(result, field.id);
        }
        const after = await inventory();
        // The checkbox readback may add or clear the implicit false default.
        // Check the new value first, then compare every other property exactly.
        const saved = verifyField(after.find((row) => row.id === field.id), field.id);
        const toggled = { ...field, required };
        if (field.type === "CHECKBOX") {
            if (Object.hasOwn(saved, "workspaceDefaultValue")) toggled.workspaceDefaultValue = saved.workspaceDefaultValue;
            else delete toggled.workspaceDefaultValue;
        }
        if (!isDeepStrictEqual(after, initial.map((row) => row.id === field.id ? toggled : row))) {
            throw new Error("entry_field_toggle_unconfirmed");
        }
        await stable();
        return { required, changed: current.required !== required };
    }
    if (field.required === optional || (await readField(field.id)).required === optional) {
        throw new Error(optional ? "entry_field_not_optional" : "entry_field_not_required");
    }
    last().observed = optional ? "ui-kiosk-off-optional-checked" : "ui-kiosk-off-required-checked";
    if (stopOnly) {
        mark("entry-field-stop-listeners");
        const hooks = await owner("webhooks.list");
        if (hooks?.workspaceWebhookCount !== 0 || !Array.isArray(hooks.webhooks) || hooks.webhooks.length) {
            throw new Error("unexpected_timer_listener");
        }
    }
    const confirmActors = async () => verifyActors(await roster(), receipt);
    return measure({ ctx, field, actors, withProject, send, owner, idle, stable, readField, verify,
        includeValue: supplied, uncheckedOnly, stopOnly, confirmActors });
}

// Never retain server text. A generic validation failure or a reference to
// another field cannot establish that our field was missing.
function omissionCategory(error, field) {
    const text = clockifyErrorDetail(error);
    const target = new RegExp("(?<![a-z0-9_-])(?:" + field.id + "|" + field.name + ")(?![a-z0-9_-])", "i");
    const marker = /\b(?:required|missing|mandatory)\b/i;
    const negative = /\b(?:not|never|optional|isn['’]t)\b/i;
    if (target.test(text)) {
        const exact = text.split(/[.!?;\n]/).some((clause) =>
            target.test(clause) && marker.test(clause) && !negative.test(clause));
        return exact ? "omission-refused" : "field-reference-only";
    }
    return marker.test(text) ? "unattributed-requirement" : "unclassified-validation";
}

// CustomFieldValue in the corrected spec defines these wire types.
// The LINK is only an entry value. Never request it or include it in diagnostics.
function entryValue(type, workspaceId, prefix) {
    switch (type) {
        case "TXT": return "entry-check-" + prefix.slice(12, 29);
        case "NUMBER": return 173;
        case "CHECKBOX": return true;
        case "LINK": return "https://app.clockify.me/workspaces/" + workspaceId + "/settings";
        case "DROPDOWN_SINGLE": return choices[0];
        case "DROPDOWN_MULTIPLE": return [...choices];
        default: throw new Error("unsupported_entry_field_type");
    }
}

function classifyReadback(saved, field, expected) {
    const values = Array.isArray(saved.customFieldValues)
        ? saved.customFieldValues.filter((v) => v?.customFieldId === field.id) : [];
    const actual = values[0];
    if (field.type === "TXT" || field.type === "NUMBER") {
        const verified = values.length === 1 && (!actual.timeEntryId || actual.timeEntryId === saved.id) &&
            (actual.value === expected || (field.type === "NUMBER" && actual.value === String(expected)));
        return verified ? "field-readback-confirmed" : "field-readback-unconfirmed";
    }
    if (values.length !== 1) return values.length ? "field-readback-duplicate" : "field-readback-absent";
    if (actual.timeEntryId != null && actual.timeEntryId !== saved.id) return "field-readback-reference";
    if (actual.sourceType != null && actual.sourceType !== "WORKSPACE") {
        return actual.sourceType === "TIMEENTRY" ? "field-readback-entry-source" : "field-readback-source";
    }
    if (isDeepStrictEqual(actual.value, expected)) return "field-readback-confirmed";
    if (actual.value == null) return "field-readback-empty";
    return typeof actual.value !== typeof expected || Array.isArray(actual.value) !== Array.isArray(expected)
        ? "field-readback-type" : "field-readback-value";
}

async function measure({ ctx, field, actors, withProject, send, owner, idle, stable, readField, verify,
    includeValue, uncheckedOnly, stopOnly, confirmActors }) {
    const { clients, workspace, workspaceId, prefix, mark, last, calls } = ctx;
    const counts = { supported: 0, restricted: 0, unknown: 0, mismatches: 0 };
    const projectName = prefix + "entry-control";
    const observed = [];
    const issued = new Set([workspaceId, field.id, ...actors.values()]);
    let projectId;

    async function confirmProject(archived = false) {
        mark("entry-field-project-check");
        const p = await owner("projects.get", { projectId });
        if (p.id !== projectId || p.workspaceId !== workspaceId || p.name !== projectName || p.public !== true ||
            typeof p.archived !== "boolean" || p.clientId || p.tasks?.length || p.template || !Array.isArray(p.memberships) ||
            p.userGroupIds?.length || p.memberships.some((m) => m.userId !== actors.get("owner") ||
                m.membershipStatus !== "ACTIVE" || (m.targetId != null && m.targetId !== projectId))) {
            throw new Error("unverified_entry_field_project");
        }
        if (!archived && p.archived) throw new Error("unexpected_archived_entry_field_project");
        return p.archived;
    }
    async function removeProject() {
        await confirmProject();
        mark("entry-field-project-cleanup");
        const archived = await owner("projects.update", { projectId, name: projectName, isPublic: true, archived: true });
        if (archived.id !== projectId || archived.workspaceId !== workspaceId || archived.name !== projectName ||
            archived.archived !== true) throw new Error("entry_field_project_archive_failed");
        for (const delay of [0, 500, 1500, 3000]) {
            if (delay) await wait(delay);
            if (await confirmProject(true)) break;
            if (delay === 3000) throw new Error("entry_field_project_archive_not_visible");
        }
        mark("entry-field-project-cleanup");
        await owner("projects.delete", { projectId });
        const remaining = await owner("projects.list", { name: projectName, archived: true, "page-size": 2 });
        if (!Array.isArray(remaining) || remaining.length || last().lastPage === false) throw new Error("entry_field_project_cleanup_failed");
    }
    async function confirmField() {
        if ((await readField(field.id)).required !== field.required) throw new Error("entry_field_requirement_changed");
        if (!projectId) return;
        mark("entry-field-project-read");
        const rows = await owner("customFields.listForProject", { projectId, ...fields });
        const targets = rows.filter((row) => row.id === field.id);
        const target = targets[0];
        if (last().lastPage === false || rows.length >= 200 || targets.length !== 1 || target.required !== field.required ||
            rows.some((row) => row.id !== field.id && row.required) ||
            target.name !== field.name || target.type !== field.type || target.workspaceId !== workspaceId ||
            target.status !== "VISIBLE" || target.entityType !== "TIMEENTRY" || target.onlyAdminCanEdit !== false ||
            (target.projectId != null && target.projectId !== projectId)) {
            throw new Error("unexpected_project_fields");
        }
        checkConfiguration(target);
    }
    async function currentTimer(role, userId) {
        mark("entry-field-timer-check");
        const current = await send(role, "timeEntries.listForUser", { userId, "in-progress": true, "page-size": 2 });
        if (!Array.isArray(current) || current.length > 1 || last().lastPage === false ||
            (stopOnly && last().lastPage !== true)) throw new Error("active_timer");
        if (!current.length) return null;
        const running = runningEntryOf(current, userId);
        if (!id(running?.id) || running.workspaceId !== workspaceId) throw new Error("active_timer");
        return running;
    }
    async function checkIdle(role, userId, deleted) {
        // A caller can still see the exact timer after the owner confirmed
        // its deletion. Never wait out a replacement or a partial listing.
        for (const delay of [0, 500, 1500, 3000]) {
            if (delay) await wait(delay);
            const running = await currentTimer(role, userId);
            if (delay && last().lastPage !== true) break;
            if (!running) return;
            if (!deleted || last().lastPage !== true || running.id !== deleted.id ||
                running.userId !== userId || running.description !== deleted.description) break;
        }
        throw new Error("active_timer");
    }

    function contextForEntry() {
        return {
            subject: "self", approved: false, locked: false, requiredCustomField: field.required, kiosk: false, task: false,
            project: withProject, ...(withProject && { visibility: "public", archived: false }),
        };
    }

    // A fresh 201 can precede the owner's first readable copy. Only retry
    // the setup read, on the same ID, for the observed missing-entry response.
    // The stop, its verification and every actor measurement remain single-shot.
    async function firstEntryRead(timeEntryId) {
        const read = () => owner("timeEntries.get", { timeEntryId });
        for (const delay of [500, 1500, 3000]) {
            try {
                return await read();
            } catch (error) {
                const missing = error?.statusCode === 404 && last().code === undefined;
                if (!missing && !([400, 404].includes(error?.statusCode) && last().code === 501)) throw error;
                await wait(delay);
            }
        }
        return read();
    }

    async function removeEntry(timeEntryId, userId, description) {
        mark("entry-field-entry-cleanup");
        await owner("timeEntries.delete", { timeEntryId });
        // A 204 can be followed by a stale listing. Only poll if the single
        // visible record is the exact item just deleted. Never repeat DELETE.
        if (last().status !== 204) throw new Error("entry_field_entry_cleanup_failed");
        for (const delay of [0, 500, 1500, 3000]) {
            if (delay) await wait(delay);
            const remaining = await owner("timeEntries.listForUser", { userId, description, "page-size": 2 });
            if (!Array.isArray(remaining) || last().lastPage === false) break;
            if (!remaining.length) return;
            const [item] = remaining;
            if (remaining.length !== 1 || item?.id !== timeEntryId || item?.userId !== userId ||
                item?.workspaceId !== workspaceId || item?.description !== description) break;
        }
        throw new Error("entry_field_entry_cleanup_failed");
    }

    // Stopping addresses a user rather than a timer ID. Never retry it. The last
    // read before PATCH must identify exactly our new timer for this actor.
    async function stopSample(role) {
        const action = "timeEntries.updateForUser";
        const userId = actors.get(role);
        const entity = { ...contextForEntry(), running: true,
            ...(field.type === "CHECKBOX" && { checkboxDefault: field.workspaceDefaultValue ?? null }),
            ...(field.type !== "TXT" && { fieldTarget: "TIMEENTRY", fieldType: field.type }) };
        const prediction = verify && clients[role].workspace(workspaceId).can(action, {
            role, entity, settings: workspace.workspaceSettings, plan: workspace.featureSubscriptionType,
        });
        const description = prefix + role.replace("_", "-") + "-field-stop";
        async function candidates() {
            mark("entry-field-stop-search");
            const rows = await owner("timeEntries.listForUser", { userId, description, "page-size": 2 });
            if (!Array.isArray(rows) || rows.length > 1 || last().lastPage !== true) throw new Error("ambiguous_field_timer");
            return rows;
        }
        if ((await candidates()).length) throw new Error("existing_field_timer");
        await idle();
        await checkIdle(role, userId);
        const start = new Date(Math.floor(Date.now() / 1000) * 1000 - 65000).toISOString();
        let timeEntryId;
        function confirm(entry, end) {
            if (!id(entry?.id) || (timeEntryId ? entry.id !== timeEntryId : issued.has(entry.id)) ||
                entry.userId !== userId || entry.workspaceId !== workspaceId || entry.description !== description ||
                (entry.projectId ?? undefined) !== projectId || entry.taskId || entry.tagIds?.length ||
                entry.isLocked !== false || entry.approvalRequestId ||
                Date.parse(entry.timeInterval?.start) !== Date.parse(start) ||
                (end ? Date.parse(entry.timeInterval.end) !== Date.parse(end) : entry.timeInterval.end !== null)) {
                throw new Error("unconfirmed_field_timer");
            }
        }
        try {
            mark("entry-field-stop-start");
            const created = await send(role, "timeEntries.create", { start, description, ...(projectId && { projectId }) });
            confirm(created);
            timeEntryId = created.id;
            issued.add(timeEntryId);
            if (last().status !== 201) throw new Error("unconfirmed_field_timer_start");
            mark("entry-field-stop-before");
            confirm(await firstEntryRead(timeEntryId));
            confirm(await currentTimer(role, userId));
            const end = new Date(Math.floor(Date.now() / 1000) * 1000).toISOString();
            if (Date.parse(start) >= Date.parse(end)) throw new Error("invalid_field_timer_end");
            mark("entry-field-stop-attempt", { entity });
            const before = calls();
            let stopped, error;
            try {
                stopped = await send(role, action, { userId, end });
            } catch (failure) {
                if (![400, 403, 404, 409, 422].includes(failure?.statusCode)) throw failure;
                error = failure;
            }
            const row = last();
            if (calls() !== before + 1 || row.role !== role || row.operationId !== operations().get(action).operationId ||
                row.status !== (error?.statusCode ?? 200)) throw new Error("unconfirmed_field_timer_stop");
            if (!error) confirm(stopped, end);
            mark("entry-field-stop-after");
            confirm(await owner("timeEntries.get", { timeEntryId }), error ? undefined : end);
            if (error) confirm(await currentTimer(role, userId));
            else await checkIdle(role, userId);
            row.observed = !error ? "omission-accepted" : row.status === 400 && row.code === 501 ?
                omissionCategory(error, field) : "http-" + row.status;
            const outcome = !error ? "supported" :
                row.status === 403 || row.observed === "omission-refused" ? "restricted" : "unknown";
            counts[outcome]++;
            if (verify && outcome !== "unknown" && prediction.status !== outcome) counts.mismatches++;
            if (outcome !== "unknown") observed.push(row);
        } finally {
            // A lost creation response can only be recovered by one exact fresh
            // match. Cleanup always deletes that ID, even on a failed stop.
            if (!timeEntryId) {
                const [found] = await candidates();
                if (found) {
                    confirm(found);
                    timeEntryId = found.id;
                }
            }
            if (timeEntryId) await removeEntry(timeEntryId, userId, description);
        }
        await checkIdle(role, userId);
    }

    async function attempt(role, kind) {
        const userId = actors.get(role);
        const timer = kind === "timer";
        const supplied = kind === "supplied";
        const suppliedValue = supplied && !uncheckedOnly && entryValue(field.type, workspaceId, prefix);
        const forUser = supplied || kind === "omitted";
        const action = forUser ? "timeEntries.createForUser" : "timeEntries.create";
        const entity = {
            ...contextForEntry(),
            ...((forUser || field.type !== "TXT") && { fieldTarget: "TIMEENTRY", fieldType: field.type }),
            ...(forUser ? { customFieldSupplied: supplied } : { mode: kind }),
            ...(supplied && field.type === "CHECKBOX" && { customFieldChecked: suppliedValue }),
            ...(field.type === "CHECKBOX" && { checkboxDefault: field.workspaceDefaultValue ?? null }),
        };
        const prediction = verify && clients[role].workspace(workspaceId).can(action, {
            role, entity, settings: workspace.workspaceSettings, plan: workspace.featureSubscriptionType,
        });
        if (timer) await checkIdle(role, userId);
        const description = prefix + role.replace("_", "-") + "-" + kind;
        const request = {
            description, ...(projectId && { projectId }), ...(forUser && { userId }),
            ...(timer ? { start: new Date(Math.floor(Date.now() / 1000) * 1000 - 65000).toISOString() } : interval),
            ...(supplied && { customFields: [{ customFieldId: field.id, sourceType: "WORKSPACE", value: suppliedValue }] }),
        };
        const before = calls();
        mark("entry-field-attempt", { entity });
        let created;
        let error;
        try {
            created = await send(role, action, request);
        } catch (failure) {
            if (![400, 403, 404, 409, 422].includes(failure?.statusCode)) throw failure;
            error = failure;
        }
        const row = last();
        if (calls() !== before + 1 || row.operationId !== operations().get(action).operationId || row.role !== role ||
            row.status !== (error?.statusCode ?? 201)) throw new Error("unconfirmed_entry_field_attempt");
        let outcome = "unknown";
        if (!error) {
            const timeEntryId = created?.id;
            if (!id(timeEntryId) || issued.has(timeEntryId) || created.workspaceId !== workspaceId ||
                created.userId !== userId || created.description !== description) throw new Error("unverified_entry_field_entry");
            issued.add(timeEntryId);
            try {
                function sameEntry(entry) {
                    return entry?.id === timeEntryId && entry.userId === userId && entry.description === description &&
                        entry.workspaceId === workspaceId && (entry.projectId ?? undefined) === projectId &&
                        !entry.taskId && !entry.approvalRequestId && !entry.isLocked && !entry.tagIds?.length &&
                        Date.parse(entry.timeInterval?.start) === Date.parse(request.start) &&
                        (timer ? !entry.timeInterval.end : Date.parse(entry.timeInterval.end) === Date.parse(request.end));
                }
                if (!sameEntry(created)) throw new Error("unexpected_entry_field_state");
                if (supplied) {
                    mark("entry-field-value-check");
                    const saved = await firstEntryRead(timeEntryId);
                    if (!sameEntry(saved)) throw new Error("unexpected_entry_field_readback");
                    row.observed = classifyReadback(saved, field, suppliedValue);
                    if (row.observed === "field-readback-confirmed") outcome = "supported";
                } else {
                    // Check visibility to the owner before the single cleanup
                    // DELETE, even if this actor didn't supply a value.
                    mark("entry-field-omission-check");
                    if (!sameEntry(await firstEntryRead(timeEntryId))) throw new Error("unexpected_entry_field_readback");
                    row.observed = "omission-accepted";
                    outcome = "supported";
                }
            } finally {
                // A timer stop acts on the current user timer. Delete this exact ID instead.
                await removeEntry(timeEntryId, userId, description);
            }
        } else if (row.status === 403) {
            outcome = "restricted";
        } else if (!supplied && field.required && row.status === 400 && row.code === 501) {
            row.observed = omissionCategory(error, field);
            if (row.observed === "omission-refused") outcome = "restricted";
        }
        if (timer) await checkIdle(role, userId, created);
        counts[outcome]++;
        if (verify && outcome !== "unknown" && prediction.status !== outcome) counts.mismatches++;
        if (outcome !== "unknown") observed.push(row);
    }

    try {
        if (withProject) {
            mark("setup");
            const project = await owner("projects.create", { name: projectName, isPublic: true });
            if (!id(project?.id) || issued.has(project.id) || project.workspaceId !== workspaceId || project.name !== projectName ||
                project.public !== true || project.archived !== false) throw new Error("unverified_entry_field_project");
            projectId = project.id;
            issued.add(projectId);
            await confirmProject();
        }
        const kinds = uncheckedOnly ? ["supplied"] : field.required ? ["supplied", "omitted", "manual", "timer"] :
            includeValue ? ["supplied", "omitted", "manual"] : ["omitted", "manual"];
        for (const role of roleNames) {
            await confirmField();
            if (stopOnly) await stopSample(role);
            else for (const kind of kinds) await attempt(role, kind);
        }
        await confirmField();
        await idle();
        if (stopOnly) await confirmActors();
        await stable();
    } finally {
        if (projectId) await removeProject();
    }
    if (counts.mismatches) throw new Error("entry_field_predictions_changed");
    for (const row of observed) row.case = "probe";
    return counts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        const { execute, beforeRequest, options } = createEntryFieldProbe(process.argv.slice(2));
        const label = "entry-field-" + options.mode.slice(2) + (options.withProject ? "-project" : "") +
            (options.optional ? "-optional" : "") + (options.supplied ? "-supplied" : "") +
            (options.uncheckedOnly ? "-unchecked" : "") + (options.stopOnly ? "-stop" : "");
        await runElevation(options.verify ? "capabilities-validation" : "capabilities", label, async (ctx) => {
            const { receipt: _receipt, ...summary } = await execute(ctx);
            console.info("Entry field observation", summary);
        }, { beforeRequest });
    } catch (error) {
        failRun(error);
    }
}
