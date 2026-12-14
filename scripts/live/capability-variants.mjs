// Supplement a sweep or its fresh training reference on the pinned transport. The
// normal sweep already covers PROJECTS and the editable USER field.
import { isDeepStrictEqual } from "node:util";

import { operations } from "@apet97/clockify115-sdk/operations";

import { verifiedActors } from "./capability-domains.mjs";
import { referenceSection } from "./capability-reference.mjs";
import { createChangesProbe } from "./elevation-changes.mjs";
import { checkedHookInventory } from "./elevation-hook-inventory.mjs";
import { createProfileFieldProbe } from "./elevation-profile-field.mjs";
import { confirmSettings, roleNames } from "./elevation.mjs";

function historyPanel(run, projectsOnly = false, reference = false) {
    if (run?.feature !== (reference ? "capabilities" : "capabilities-validation")) throw new Error("expected_held_out_capture");
    let count = 0;
    const control = run.rows.find((r) => r.case === "probe" && r.entity?.changes === (reference ? "TAGS" : "PROJECTS"));
    const { start, end } = control?.request?.query ?? {};
    if (control && Date.parse(end) - Date.parse(start) !== 60_000) throw new Error("unconfirmed_variant_history");
    for (const method of ["listCreated", "listUpdated", "listDeleted"]) {
        const op = operations().get("entityChangesExperimental." + method);
        const types = op.input.properties.query.properties.type.items.enum;
        const filters = projectsOnly ? ["PROJECTS"] : [...types, ["PROJECTS", "TAGS"], ["TAGS", "PROJECTS"]];
        for (const role of roleNames) {
            const remaining = new Set(filters.map((type) => JSON.stringify(type)));
            if (reference) remaining.delete(JSON.stringify("PROJECTS"));
            for (const row of run.rows) {
                if (row.operationId !== op.operationId || row.role !== role || row.case !== "probe") continue;
                const type = row.entity?.changes;
                if (!remaining.delete(JSON.stringify(type)) ||
                    !isDeepStrictEqual(row.request?.query, { type, start, end, limit: "1" }) ||
                    (row.status !== 403 && (row.status !== 200 || row.lastPage === false ||
                        !isDeepStrictEqual(row.response, [])))) throw new Error("unconfirmed_variant_history");
                count++;
            }
            if (remaining.size) throw new Error("missing_variant_history");
        }
    }
    return count;
}

function confirmedProfile(rows, row) {
    const index = rows.indexOf(row);
    const before = rows[index - 2], after = rows[index + 1];
    const parts = row.request.path.split("/");
    const put = row.method === "PUT";
    const user = parts.at(put ? -4 : -1);
    const field = put ? { customFieldId: parts.at(-2), ...row.request.body } : row.request.body.userCustomFields[0];
    for (const read of [before, after]) {
        if (read?.case !== "profile-field-read" || read.role !== "owner" || read.status !== 200 ||
            read.settings !== row.settings || read.operationId !== "getMemberProfile" ||
            read.request.path.split("/").at(-1) !== user || !Array.isArray(read.response?.userCustomFieldValues)) return false;
    }
    const values = after.response.userCustomFieldValues;
    if (row.status >= 200 && row.status < 300) {
        return row.observed === "field-readback-confirmed" && values.length === 1 &&
            values[0].customFieldId === field.customFieldId && values[0].value === field.value &&
            before.response.userCustomFieldValues[0]?.value !== field.value;
    }
    return row.observed === "field-unchanged" && isDeepStrictEqual(values, before.response.userCustomFieldValues);
}

// This can also be run offline against the redacted held-out cassette.
// validateSweep separately scores all eligible predictions, including these.
export function validateVariants(run) {
    return checkControls(run, false);
}

function checkControls(run, reference) {
    const history = historyPanel(run, false, reference);
    let adminFields = 0;
    for (const name of ["users.updateUserCustomFieldValue", "memberProfiles.update"]) {
        const op = operations().get(name);
        for (const role of roleNames) for (const subject of ["self", "other"]) {
            const matches = run.rows.filter((row) => row.case === "probe" && row.operationId === op.operationId &&
                row.role === role && row.entity?.subject === subject && row.entity.onlyAdminCanEdit === true);
            const row = matches[0];
            if (matches.length !== 1 || row.entity.fieldTarget !== "USER" || row.entity.fieldType !== "TXT" ||
                row.entity.requiredCustomField !== false || !confirmedProfile(run.rows, row)) {
                throw new Error("unconfirmed_variant_profile_field");
            }
            adminFields++;
        }
    }
    return { history, adminFields };
}

export async function probeVariants(ctx) {
    const reference = referenceSection(ctx) === "variants";
    if (!reference) historyPanel(ctx.observations(), true);
    const actors = verifiedActors(ctx);
    const owner = ctx.clients.owner.workspace(ctx.workspaceId);
    // The standalone history controls require their own initial and final
    // workspace reads. Their guards validate every serialized GET, including
    // both orders of the repeated type parameter, and discard private data.
    for (const combined of [false, true]) {
        const section = createChangesProbe(false, operations(), { combined });
        ctx.setGuard(section.beforeRequest);
        try {
            ctx.mark("variants-settings-check");
            confirmSettings(ctx, await owner.workspaces.get());
            await section.execute(ctx);
        } finally {
            ctx.setGuard(undefined);
        }
    }
    ctx.mark("variants-hook-inventory");
    if (checkedHookInventory(await owner.webhooks.list(), ctx.workspaceId).length) throw new Error("nonempty_hook_inventory");
    const fields = createProfileFieldProbe({ admin: true });
    ctx.setGuard(fields.beforeRequest);
    try {
        await fields.execute(ctx, actors);
    } finally {
        ctx.setGuard(undefined);
    }
    return checkControls(ctx.observations(), reference);
}
