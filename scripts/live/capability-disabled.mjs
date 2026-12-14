// A module can refuse even an owner's fixture creation when disabled. Create
// disposable targets while it is on and keep their identities in memory under
// one live lock. Wait for a manual change in the pinned workspace between
// stages. Each stage has its own recorded settings read before any probes.
// The same order reversed checks duplication of an older entry after a
// missing field becomes required.
import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { createProbe, differences, identifyAll, measureProfile } from "./capability-sweep.mjs";
import { checkedHookInventory } from "./elevation-hook-inventory.mjs";
import { confirmSettings, failRun, runElevation } from "./elevation.mjs";

const requirements = ["forceProjects", "forceTasks", "forceTags", "forceDescription"];
const valueOf = (settings, key) => key === "timeOff.active" ? settings.timeOff?.active : settings[key];
const validRelay = (key, relay) => relay === undefined || relay === "--quick-relay" ||
    (relay === "--entry-writes" && requirements.includes(key));

export function moduleOptions(argv, tty) {
    const [name, flag, managers, relay, ...other] = argv;
    if (flag !== "--kiosk-off" || managers !== "--managers-unchanged" || !validRelay(name, relay) || other.length || !tty) {
        throw new Error("confirm_module_profile");
    }
    return { name, relay };
}

// The setup targets deliberately remain alive across the switch. Give
// ordinary probes a separate fixture namespace in the same locked run, so
// their empty-inventory checks cannot consume or reject the outer targets.
export function switchedBatch(batch, workspace, key, clock = new Date()) {
    const prefix = "zz-sdk-test-" + clock.toISOString().replace(/\D/g, "") + "-";
    if (prefix === batch.prefix || !/^zz-sdk-test-\d{17}-$/.test(prefix)) throw new Error("ambiguous_sweep_prefix");
    return { ...batch, workspace, prefix, preseededScheduling: key === "schedulingEnabled" };
}

export function confirmModuleChange(ctx, key, acknowledge) {
    const owner = ctx.clients.owner.workspace(ctx.workspaceId);
    const original = !requirements.includes(key);
    let next = !original;
    let switched;
    return async function change(setting, enabled) {
        if (setting !== key || enabled !== next) throw new Error("unexpected_module_transition");
        if (valueOf(ctx.workspace.workspaceSettings, key) !== original) throw new Error("unexpected_module_baseline");
        const initialSettings = ctx.workspace.workspaceSettings;
        const update = key === "timeOff.active" ? { timeOff: { ...initialSettings.timeOff, active: enabled } } : { [key]: enabled };
        const expected = { ...ctx.workspace, workspaceSettings: { ...initialSettings, ...update } };
        const mirrors = key === "schedulingEnabled" && expected.workspaceSettings.schedulingSettings?.enabled === original;
        if (mirrors) {
            expected.workspaceSettings.schedulingSettings = { ...expected.workspaceSettings.schedulingSettings, enabled };
        }
        const message = key + "=" + String(enabled);
        // Never rely on an acknowledgement alone. A changed sibling setting,
        // a different workspace, or an unconfirmed plan invalidates this stage.
        // Arm restoration before prompting in case the change is made but
        // the acknowledgement or its first readback fails.
        next = !enabled;
        if (await acknowledge(message) !== message) throw new Error("module_confirmation_required");
        ctx.mark(enabled === original ? "module-restored" : enabled ? "requirement-enabled" : "module-disabled");
        let current = await owner.workspaces.get();
        // A stale browser tab can display the click and then redirect to
        // sign-in without saving it. If and only if the API still shows
        // the exact measured state, keep the receipts available for a
        // second manual restore. Never flip a setting on the caller's behalf.
        if (enabled === original && switched && valueOf(current.workspaceSettings, key) !== original) {
            confirmSettings({ workspace: switched, project: ctx.project }, current);
            if (await acknowledge(message) !== message) throw new Error("module_confirmation_required");
            ctx.mark("module-restored");
            current = await owner.workspaces.get();
        }
        confirmSettings({ workspace: expected, project: ctx.project }, current);
        const settings = ctx.observations().settings[ctx.last().settings];
        const initial = ctx.project(ctx.workspace.workspaceSettings);
        const changed = mirrors ? [key, "schedulingSettings"] : Object.keys(update);
        if (!settings || valueOf(settings, key) !== enabled ||
            !isDeepStrictEqual(differences(settings, initial), enabled === original ? [] : changed)) {
            throw new Error("unconfirmed_module_state");
        }
        switched = enabled === original ? undefined : structuredClone(current);
        return current;
    };
}

// The outer panel owns the fixtures and the try/finally that restores the
// switch. Only measure the active stage, never the return to the baseline.
export function measureOnChange(batch, key, acknowledge, relay) {
    const required = requirements.includes(key);
    if (!validRelay(key, relay)) throw new Error("confirm_module_profile");
    const change = confirmModuleChange(batch, key, acknowledge);
    return async (setting, enabled) => {
        const current = await change(setting, enabled);
        if (!relay || enabled !== required) return;
        try {
            const nested = switchedBatch(batch, current, setting);
            if (relay === "--entry-writes") {
                const { probeCore } = await import("./capability-core.mjs");
                await probeCore(nested, { entryWrites: key });
            } else {
                await measureProfile(nested);
            }
        } finally {
            batch.setGuard(undefined);
        }
        batch.mark("module-measured");
        const owner = batch.clients.owner.workspace(batch.workspaceId);
        confirmSettings({ ...batch, workspace: current }, await owner.workspaces.get());
    };
}

async function run(key, execute, acknowledge, relay) {
    let guard;
    function beforeRequest(wire) {
        if (wire.dataSent?.notifyUsers === true || wire.dataSent?.sendEmail === true) throw new Error("notification_forbidden");
        guard?.(wire);
    }
    const label = key === "timeOff.active" ? "time-off" : key.replace(/Enabled$/, "").toLowerCase();
    await runElevation("capabilities", "sweep-targets-" + label, async (ctx) => {
        const { clients, workspaceId, workspace, project, mark } = ctx;
        const duplicate = requirements.includes(key);
        const baseline = key === "forceTasks" ? ["forceProjects"] : [];
        if (!isDeepStrictEqual(differences(project(workspace.workspaceSettings)), baseline) ||
            valueOf(workspace.workspaceSettings, key) !== !duplicate ||
            (key === "forceTasks" && workspace.workspaceSettings.forceProjects !== true)) {
            throw new Error("unexpected_module_baseline");
        }
        const owner = clients.owner.workspace(workspaceId);
        mark("module-hook-inventory");
        if (checkedHookInventory(await owner.webhooks.list(), workspaceId).length) throw new Error("nonempty_hook_inventory");
        const actors = await identifyAll(ctx, owner);
        const batch = { ...ctx, ...actors, setGuard(fn) { guard = fn; }, probe: createProbe(ctx), kiosk: false,
            teamManagerCreation: true, managerEntryVisibility: "all", managerBillableEdit: true };
        await execute(batch, measureOnChange(batch, key, acknowledge, relay));
        mark("module-final");
        confirmSettings(ctx, await owner.workspaces.get());
        const data = ctx.observations();
        const probes = data.rows.filter((row) => row.case === "probe");
        const values = new Set(probes.map((row) => valueOf(data.settings[row.settings], key)));
        if (!isDeepStrictEqual(values, new Set(duplicate ? [false, true] : [false]))) {
            throw new Error("unknown_module_measurement");
        }
        console.info("Confirmed module probes", probes.length);
        if (relay) {
            const { validateSweep } = await import("./capability-validation.mjs");
            // The legacy field harness labels confirmed rows settings-probe.
            // Include them in the training checks without relabeling receipts.
            const check = relay === "--entry-writes" ? { ...data, rows: data.rows.map((row) =>
                row.case === "settings-probe" ? { ...row, case: "probe" } : row) } : data;
            console.info("Sweep", validateSweep(check, false));
        }
    }, { beforeRequest });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const tty = createInterface({ input: process.stdin, output: process.stdout });
    const confirm = (message) => tty.question("After changing only " + message + " in the sandbox, enter " + message + "\n");
    try {
        const { name, relay } = moduleOptions(process.argv.slice(2), process.stdin.isTTY);
        if (name === "expenses") {
            const { probeDisabledExpenses } = await import("./capability-disabled-expenses.mjs");
            await run("expensesEnabled", probeDisabledExpenses, confirm, relay);
        } else if (name === "invoicing") {
            const { probeDisabledInvoicing } = await import("./capability-disabled-invoicing.mjs");
            await run("invoicingEnabled", probeDisabledInvoicing, confirm, relay);
        } else if (name === "scheduling") {
            const { probeDisabledScheduling } = await import("./capability-disabled-scheduling.mjs");
            await run("schedulingEnabled", probeDisabledScheduling, confirm, relay);
        } else if (name === "timeOff") {
            const { probeDisabledTimeOff } = await import("./capability-disabled-time-off.mjs");
            await run("timeOff.active", probeDisabledTimeOff, confirm, relay);
        } else if (requirements.includes(name)) {
            const { probeRequiredDuplicates } = await import("./capability-required-duplicates.mjs");
            await run(name, (ctx, change) => probeRequiredDuplicates(ctx, name, change), confirm, relay);
        } else throw new Error("unknown_module");
    } catch (error) {
        failRun(error);
    } finally {
        tty.close();
    }
}
