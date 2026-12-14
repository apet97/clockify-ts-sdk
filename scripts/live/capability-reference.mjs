#!/usr/bin/env node
// Fresh training only. Example (omit the final names to run all sections):
// node scripts/live/capability-reference.mjs --reference --kiosk-off --managers-unchanged reports entities
// Each section has its own pinned, serial cassette. No core, webhook or
// domain sweeps run here. A failed section may be repeated by name.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { questionKey } from "../lib/capability-panel.mjs";
import { createProbe, differences, identifyAll } from "./capability-sweep.mjs";
import { checkedHookInventory } from "./elevation-hook-inventory.mjs";
import { confirmSettings, failRun, roleNames, runElevation } from "./elevation.mjs";

const evidence = new URL("../../spec/evidence/", import.meta.url);
const read = (name) => JSON.parse(readFileSync(new URL(name, evidence), "utf8"));
const sections = ["variants", "approved", "reports", "entities", "entries", "billable", "duplicates",
    "field-txt", "field-number", "field-link", "field-single", "field-multiple", "field-checkbox", "addon", "managed", "unmanaged"];
const approvals = ["--reference", "--kiosk-off", "--managers-unchanged"];

// Existing held-out helpers may also run on exactly one authorized training
// section. A flag on an arbitrary context or a passed-in cassette never grants
// this access. The recorder always sees the real feature and the real rows.
const active = new WeakMap();
export function referenceSection(ctx) {
    return active.get(ctx);
}

export function referenceSections(args) {
    const chosen = args.filter((arg) => !approvals.includes(arg));
    if (!approvals.every((flag) => args.includes(flag)) || new Set(args).size !== args.length ||
        chosen.some((name) => !sections.includes(name))) throw new Error("confirm_reference_profile");
    return chosen.length ? chosen : [...sections];
}

// Compare full snapshots at entry, after fixtures, and on every intermediate
// workspace receipt. No inference of new settings on older recordings.
export function checkReference(ctx, initial = false) {
    const run = ctx.observations();
    const first = run.rows[0];
    const matches = (settings) => settings && differences(settings).length === 0 &&
        !JSON.stringify(settings).includes('"redacted"');
    if (run.feature !== "capabilities" || run.workspaceIdSha256 !== read("live-sandbox-fingerprint.json").workspaceIdSha256 ||
        (initial && run.rows.length !== 1) || first?.case !== "workspace" || first.role !== "owner" ||
        first.status !== 200 || first.operationId !== "getWorkspaceInfo" || !matches(first.response?.workspaceSettings) ||
        ctx.workspaceId !== ctx.workspace.id || ctx.workspace.featureSubscriptionType !== "TRIAL" ||
        !matches(ctx.project(ctx.workspace.workspaceSettings)) || !Object.values(run.settings).every(matches) ||
        !run.rows.every((r) => r.plan === "TRIAL" && r.tokenType === "apiKey" && r.region === "global" &&
            Object.hasOwn(run.settings, r.settings) && (r.operationId !== "getWorkspaceInfo" ||
                (r.status === 200 && matches(r.response?.workspaceSettings))))) throw new Error("unexpected_reference_settings");
    return run;
}

// The earlier training sweep supplies only an index of common shapes to skip.
// Ignore outcomes, statuses and fixture IDs. Every new outcome must come from
// a fresh live request, including any paired controls needed for refusals.
function commonEntities() {
    const run = read("cassettes/elevation/capabilities-sweep-baseline-20261213213822215.json");
    if (run.feature !== "capabilities") throw new Error("unexpected_common_panel");
    const common = new Set(run.rows.filter((r) => r.case === "probe" && r.entity)
        .map((r) => questionKey(r.operationId, r.role, r.entity)));
    return (operation, role, entity) => common.has(questionKey(operation, role, entity));
}

async function guarded(ctx, probe) {
    ctx.setGuard(probe.beforeRequest);
    try {
        await probe.execute(ctx);
    } finally {
        ctx.setGuard(undefined);
    }
}

async function measure(name, ctx) {
    switch (name) {
        case "managed":
            return (await import("./capability-managed.mjs")).probeManagedWrites(ctx);
        case "unmanaged":
            return (await import("./capability-managed.mjs")).probeManagedWrites(ctx, { unmanagedOnly: true });
        case "addon":
            return (await import("./capability-addon.mjs")).probeAddonFilter(ctx);
        case "variants":
            return (await import("./capability-variants.mjs")).probeVariants(ctx);
        case "approved":
            return (await import("./elevation-approved-entry.mjs")).probeApproved(ctx, true);
        case "reports": {
            const { createSubjectMeasureProbe } = await import("./elevation-measures.mjs");
            return guarded(ctx, createSubjectMeasureProbe(false, { supplement: true }));
        }
        case "entities":
            ctx.commonEntity = commonEntities();
            return (await import("./capability-entities.mjs")).probeEntities(ctx);
        case "entries":
            return (await import("./capability-entries.mjs")).probeEntries(ctx);
        case "billable": {
            const { createBillableProbe } = await import("./elevation-billable.mjs");
            for (const initial of [false, true]) await guarded(ctx, createBillableProbe({ adminsOnly: false, initial }));
            return;
        }
        case "duplicates":
            return (await import("./capability-required-duplicates.mjs")).validateDuplicates(ctx);
        default:
            return (await import("./capability-entry-fields.mjs")).probeEntryFields(ctx);
    }
}

export function referenceProbes(args) {
    return referenceSections(args).map((name) => {
        let guard, started = false;
        function beforeRequest(wire) {
            if (wire.dataSent?.notifyUsers === true || wire.dataSent?.sendEmail === true) {
                throw new Error("notification_forbidden");
            }
            guard?.(wire);
        }
        async function execute(ctx) {
            if (started) throw new Error("reused_reference_section");
            started = true;
            checkReference(ctx, true);
            const owner = ctx.clients.owner.workspace(ctx.workspaceId);
            ctx.last().observed = "ui-kiosk-off";
            ctx.mark("reference-hook-inventory");
            if (checkedHookInventory(await owner.webhooks.list(), ctx.workspaceId).length) throw new Error("nonempty_hook_inventory");
            ctx.last().response = null;

            // The other panels perform their own role and identity checks.
            const actors = ["variants", "entities", "entries", "duplicates", "addon", "managed", "unmanaged"].includes(name)
                ? await identifyAll(ctx, owner) : {};
            const batch = {
                ...ctx, ...actors, probe: createProbe(ctx), setGuard(fn) { guard = fn; },
                kiosk: false, teamManagerCreation: true, managerEntryVisibility: "all", managerBillableEdit: true,
            };
            active.set(batch, name);
            try {
                await measure(name, batch);
            } finally {
                active.delete(batch);
                guard = undefined;
            }
            if (name === "billable") {
                // The final owner read is already performed by the billable
                // guard. Keep its label for the independent edit controls.
                if (ctx.last().case !== "billable-settings") throw new Error("missing_billable_settings");
            } else {
                ctx.mark("reference-settings-check");
                confirmSettings(ctx, await owner.workspaces.get());
            }
            ctx.last().observed = "settings-unchanged";
            const run = checkReference(ctx);
            const probes = run.rows.filter((r) => ["probe", "settings-probe", "entry-field-attempt",
                "entry-field-stop-attempt"].includes(r.case));
            if (name === "unmanaged") {
                if (probes.length !== 8 || !probes.every((r) => r.role === "team_manager" &&
                    r.entity.managedUser === false && r.entity.subject === "other")) throw new Error("missing_unmanaged_comparison");
            } else if (roleNames.some((role) => !probes.some((row) => row.role === role))) throw new Error("missing_reference_role");
            console.info("Training", name, probes.length, "probes in", run.rows.length, "requests");
        }
        return { label: "sweep-reference-" + name, beforeRequest, execute };
    });
}

async function campaign(args) {
    for (const { label, beforeRequest, execute } of referenceProbes(args)) {
        await runElevation("capabilities", label, execute, { beforeRequest });
    }
}

// Leave loading of the shared helpers until after this module has initialized.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    campaign(process.argv.slice(2)).catch(failRun);
}
