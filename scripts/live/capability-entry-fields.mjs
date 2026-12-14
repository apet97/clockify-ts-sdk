// Use the standalone field probe's exact target guard, receipt, independent
// value readback and inventory restoration inside a held-out batch.
import { isDeepStrictEqual } from "node:util";

import { referenceSection } from "./capability-reference.mjs";
import { createEntryFieldProbe } from "./elevation-entry-field.mjs";
import { checkedHookInventory } from "./elevation-hook-inventory.mjs";

export async function probeEntryFields(ctx, only) {
    const types = ["txt", "number", "link", "single", "multiple", "checkbox"];
    const reference = types.find((type) => referenceSection(ctx) === "field-" + type);
    if ((!reference && ctx.observations().feature !== "capabilities-validation") || ctx.kiosk !== false ||
        (only !== undefined && (reference || !types.includes(only)))) {
        throw new Error("expected_held_out_capture");
    }
    const settings = ctx.workspace.workspaceSettings;
    // These cases have no corresponding measurements under a required
    // project, task, description or tag. The coverage check confirms this
    // independently using the final SDK against each historical entity.
    if (["forceDescription", "forceProjects", "forceTasks", "forceTags"].some((key) => settings[key] === true)) return;
    const ws = ctx.clients.owner.workspace(ctx.workspaceId);
    ctx.mark("entry-field-listeners");
    if (checkedHookInventory(await ws.webhooks.list(), ctx.workspaceId).length) throw new Error("nonempty_hook_inventory");
    async function command(...args) {
        const section = createEntryFieldProbe(args);
        ctx.setGuard(section.beforeRequest);
        try {
            return await section.execute(ctx);
        } finally {
            ctx.setGuard(undefined);
        }
    }
    const flag = "--kiosk-off";
    for (const type of reference || only ? [reference ?? only] : types) {
        const setup = await command("--setup", flag, ...(type === "txt" ? [] : ["--" + type]));
        const { receipt } = setup;
        try {
            if (!setup.required && !(await command("--required", receipt, flag)).required) {
                throw new Error("entry_field_not_required");
            }
            for (const required of [true, false]) {
                if (!required && (await command("--optional", receipt, flag)).required !== false) {
                    throw new Error("entry_field_not_optional");
                }
                for (const project of [false, true]) {
                    const args = ["--measure", receipt, flag, ...(!required ? ["--optional"] : []),
                        ...(project ? ["--project"] : [])];
                    await command(...args);
                    if (required && type === "checkbox") await command(...args, "--unchecked-only");
                    await command(...args, "--stop-only");
                }
            }
        } finally {
            await command("--cleanup", receipt);
        }
    }
}

// Score anonymous validation errors only when this same run demonstrates
// both the successful optional control and the verified supplied value.
// Successful reads and unchanged timers are checked in the live fixture.
export function fieldRefusal(row, rows) {
    const entity = row.entity;
    if (row.status !== 400 || row.code !== 501 || entity?.requiredCustomField !== true ||
        entity.customFieldSupplied === true || entity.kiosk !== false || entity.subject !== "self") return false;
    if (row.case === "probe" && row.observed === "omission-refused") return true;
    if (!["entry-field-attempt", "entry-field-stop-attempt"].includes(row.case) ||
        row.observed !== "field-reference-only") return false;
    const optional = { ...entity, requiredCustomField: false };
    const matches = (item) => item.case === "probe" && item.role === row.role &&
        item.settings === row.settings && item.status >= 200 && item.status < 300;
    const permitted = rows.some((item) => matches(item) && item.operationId === row.operationId &&
        item.observed === "omission-accepted" && isDeepStrictEqual(item.entity, optional));
    if (!permitted) return false;
    const type = entity.fieldType ?? "TXT";
    const supplied = rows.some((item) => matches(item) && item.observed === "field-readback-confirmed" &&
        item.entity?.project === entity.project && item.entity?.fieldType === type && item.entity.subject === "self" &&
        item.entity.requiredCustomField === true && item.entity.customFieldSupplied === true &&
        item.request?.body?.customFields?.length === 1 &&
        rows.some((read) => read.case === "entry-field-value-check" && read.status === 200 &&
            read.response?.id && read.response.id === item.response?.id && read.response.customFieldValues?.some((value) =>
                value.customFieldId === item.request.body.customFields[0].customFieldId)));
    if (!supplied) return false;
    if (row.case === "entry-field-attempt") return true;
    const index = rows.indexOf(row);
    const before = rows[index - 1], after = rows[index + 1];
    const timer = before?.response?.[0];
    return before?.case === "entry-field-timer-check" && timer?.id && after?.case === "entry-field-stop-after" &&
        timer.id === after.response?.id && timer.timeInterval?.end == null && after.response.timeInterval?.end == null;
}
