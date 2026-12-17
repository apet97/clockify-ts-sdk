import { readdirSync, readFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual as equal } from "node:util";

import { operations } from "@apet97/clockify115-sdk/operations";

import { matchesSpotCheckAnchor, pendingSpotChecks, spotCheckStatus, spotCheckTag } from "../lib/capability-inference.mjs";
import { canonical, settingValues } from "../lib/capability-settings.mjs";
import {
    checkLeftovers, checkListeners, closeSettings, createAttempts, createWriter, identifyRoles, parseFlags,
} from "./capability-probe.mjs";
import { createFixtures, fitsSettings } from "./capability-spot-fixtures.mjs";
import { differences } from "./capability-sweep.mjs";
import { openReceiver } from "./elevation-receiver.mjs";
import { confirmSettings, failRun, runElevation, standardRoles } from "./elevation.mjs";

const SETTINGS_POLLS = 90;
const SETTINGS_POLL_MS = 10_000;

const root = new URL("../../", import.meta.url);
const cassettes = new URL("spec/evidence/cassettes/elevation/", root);
export function spotCheckArguments(args) {
    const flags = parseFlags(args, { values: ["filter-setting", "ids"], flags: ["current-settings", "quick-relay", "switched"] });
    const filter = flags["filter-setting"];
    if ((filter === undefined) === (flags["current-settings"] === undefined)) throw new Error("invalid_probe_arguments");
    const modes = { quickRelay: flags["quick-relay"] === true, switched: flags.switched === true };
    if (flags.ids !== undefined) modes.ids = new Set(flags.ids.split(","));
    if (filter === undefined) return modes;
    const [, key, text] = /^([A-Za-z][\w.]*)=(.+)$/.exec(filter) ?? [];
    if (!key) throw new Error("invalid_probe_arguments");
    let value;
    try {
        value = JSON.parse(text);
    } catch {
        value = text;
    }
    return { ...modes, filter: { key, value } };
}

function recordedProfile({ derivedFrom: [source] }) {
    const [cassette, index] = source.split("#rows/");
    if (!/^spec\/evidence\/cassettes\/elevation\/[a-z0-9-]+\.json$/.test(cassette)) throw new Error("invalid_spot_check_source");
    const run = JSON.parse(readFileSync(new URL(cassette, root), "utf8"));
    const row = run.rows[Number(index)];
    return { ...row, settings: run.settings[row.settings] };
}

/**
 * Checks whose condition holds under these settings: the module is off, or
 * everything that matters is equal to or stricter than in the recording.
 */
export function applicableChecks(table, settings, filter, profileOf = recordedProfile) {
    const checks = table.derived?.spotChecks;
    if (!Array.isArray(checks) || !checks.length) throw new Error("missing_spot_checks");
    const live = canonical(settingValues(settings));
    const anchors = new Map();
    return checks.filter((check) => {
        if (filter) {
            const change = check.change ?? {};
            if (!(check.setting === filter.key && equal(check.value, filter.value)) &&
                !(Object.hasOwn(change, filter.key) && equal(change[filter.key], filter.value))) return false;
        }
        const [source] = check.derivedFrom;
        if (!anchors.has(source)) anchors.set(source, canonical(settingValues(profileOf(check).settings)));
        return matchesSpotCheckAnchor(table, check, live, anchors.get(source));
    });
}

export function scoreChecks(checks, rows, controls = []) {
    const evidence = rows.concat(controls);
    const list = operations();
    const result = { passed: [], mismatches: [], unmeasured: [] };
    for (const check of checks) {
        const found = rows.filter((row) => row.case === "probe" && row.observed === spotCheckTag(check.id) && row.role === check.role &&
            row.operationId === list.get(check.action)?.operationId && equal(row.entity, check.entity));
        const statuses = [...new Set(found.map((row) => row.status))];
        if (!found.length) result.unmeasured.push(check.id);
        else if (found.every((row) => spotCheckStatus(evidence, row, check) === "restricted")) result.passed.push(check.id);
        else result.mismatches.push({ id: check.id, statuses });
    }
    return result;
}

/** Checks that an earlier complete run already confirmed. */
export function confirmedChecks(table, runs, profileOf = recordedProfile) {
    const captures = runs.filter((run) => run.feature === "capabilities-spot-check").map((run) => ({ run }));
    const byId = new Map([...operations()].map(([name, op]) => [op.operationId, name]));
    const pending = new Set(pendingSpotChecks(table.derived, captures, { actionOf: (id) => byId.get(id), table, profileOf }));
    return new Set(table.derived.spotChecks.filter((check) => !pending.has(check)).map(({ id }) => id));
}

const recordedRuns = () => readdirSync(cassettes).filter((name) => /^capabilities-spot-check-.+\.json$/.test(name))
    .map((name) => JSON.parse(readFileSync(new URL(name, cassettes), "utf8")));

async function awaitSettings(ctx, matches, message) {
    console.info(message);
    for (let i = 0; i < SETTINGS_POLLS; i++) {
        ctx.mark("spot-settings-read");
        const workspace = await ctx.clients.owner.workspace(ctx.workspaceId).workspaces.get();
        if (matches(workspace)) return workspace;
        await wait(SETTINGS_POLL_MS);
    }
    throw new Error("settings_wait_timeout");
}

export async function probeSpotChecks(ctx, writer, { table, filter, ids: wanted, quickRelay, switched, confirmed, receive = openReceiver }) {
    const { workspace, project } = ctx;
    const settings = project(workspace.workspaceSettings);
    console.info("Changed settings", differences(settings).join(",") || "none");
    if (settings.kioskEnabled !== false) throw new Error("unexpected_kiosk_control");
    const all = table.derived?.spotChecks;
    if (wanted && [...wanted].some((id) => !all.some((check) => check.id === id))) throw new Error("unknown_spot_check_id");
    const open = (check) => standardRoles.includes(check.role) && (wanted ? wanted.has(check.id) : !confirmed.has(check.id));
    const due = (current) => applicableChecks(table, current, filter).filter((check) =>
        open(check) && fitsSettings(check, current, { prepared: switched }));
    const planned = switched ? all.filter((check) => check.rule !== "required-field" && open(check)) : due(settings);
    console.info("Spot checks planned", planned.length, "of", all.length, "already confirmed", confirmed.size);
    if (!planned.length) throw new Error("no_applicable_spot_checks");
    const usesHook = (check) => check.action.startsWith("webhooks.");
    if (planned.some(usesHook) && !quickRelay) throw new Error("explicit_quick_relay_required");
    planned.sort((a, b) => Number(usesHook(a)) - Number(usesHook(b)));
    await checkListeners(ctx);

    const { ids, users } = await identifyRoles(ctx, writer, standardRoles);
    const { attempt, promote } = createAttempts(ctx, writer);
    const fixtures = createFixtures(ctx, writer, { ids, users, receive });
    async function measure(check, { input, wire, accepted, control, after }) {
        const result = await attempt(check.role, check.action, check.entity, input, wire);
        result.row.observed = spotCheckTag(check.id);
        if (result.ok) await accepted?.(result.data);
        if (control && !result.ok) {
            await control.before?.();
            ctx.mark("spot-control", { observed: spotCheckTag(check.id) });
            await writer.send(ctx, check.role, check.action, control.input);
            ctx.mark("part3-setup");
        }
        await after?.();
    }
    let restored = true;
    try {
        if (switched) {
            const ready = new Map();
            for (const check of planned) ready.set(check, await fixtures.prepare(check));
            restored = false;
            try {
                const changed = await awaitSettings(ctx, (current) => due(project(current.workspaceSettings)).filter((check) => check.rule !== "required-field").length === planned.length,
                    "WAITING_FOR_SWITCH");
                console.info("Changed settings", differences(project(changed.workspaceSettings)).join(","));
                for (const check of planned) await measure(check, ready.get(check));
                ctx.mark("spot-settings-read");
                confirmSettings({ workspace: changed, project }, await ctx.clients.owner.workspace(ctx.workspaceId).workspaces.get());
            } finally {
                await awaitSettings(ctx, (current) => {
                    try {
                        confirmSettings(ctx, current);
                        return true;
                    } catch {
                        return false;
                    }
                }, "WAITING_FOR_RESTORE");
                restored = true;
            }
        } else {
            for (const check of planned) await measure(check, await fixtures.prepare(check));
        }
    } finally {
        if (restored) await fixtures.remove();
    }
    await checkLeftovers(ctx, Object.values(ids));
    await closeSettings(ctx);
    console.info("Answers", promote());
    const result = scoreChecks(planned, ctx.observations().rows);
    for (const item of result.mismatches) console.info("Mismatch", JSON.stringify(item));
    for (const id of result.unmeasured) console.info("Not measured", id);
    console.info("Spot checks", { passed: result.passed.length, mismatches: result.mismatches.length, unmeasured: result.unmeasured.length });
    return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        const options = spotCheckArguments(process.argv.slice(2));
        const table = JSON.parse(readFileSync(new URL("spec/evidence/capability-settings.json", root), "utf8"));
        const writer = createWriter();
        await runElevation("capabilities-spot-check", "sweep-checks", async (ctx) => {
            const result = await probeSpotChecks(ctx, writer, { ...options, table, confirmed: confirmedChecks(table, recordedRuns()) });
            if (result.mismatches.length || result.unmeasured.length) process.exitCode = 1;
        }, { beforeRequest: writer.beforeRequest, allowNonTagWebhooks: true });
    } catch (error) {
        failRun(error);
    }
}
