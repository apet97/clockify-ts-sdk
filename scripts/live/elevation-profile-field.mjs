// Disposable USER fields only. A member-profile PATCH is never attempted in
// the presence of another field, even if the server implements replacement.
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { operations } from "@apet97/clockify115-sdk/operations";

import { failRun, roleNames, runElevation } from "./elevation.mjs";
import { identify } from "./elevation-entities.mjs";

const valid = (value) => typeof value === "string" && /^[a-f0-9]{24}$/.test(value);
const patch = "memberProfiles.update";
const put = "users.updateUserCustomFieldValue";
const read = "memberProfiles.get";
const list = "customFields.listForWorkspace";
const create = "customFields.createForWorkspace";
const remove = "customFields.deleteForWorkspace";
const query = { "entity-type": ["USER"], page: 1, "page-size": 200 };

// No retries, extra query parameters, built-in profile attributes or additional
// array elements. Validate the final serialized request, including setup/cleanup.
export function createProfileFieldProbe({ admin = false, verify = false, managerControls = false } = {}) {
    let pending;
    function beforeRequest({ role, op, url, dataSent }) {
        const grant = pending;
        pending = undefined;
        if (!grant && ["workspaces.get", "users.list", "timeEntries.create", "timeEntries.delete"].includes(op.name)) return;
        if (!grant || grant.role !== role || grant.action !== op.name || grant.url !== url.href ||
            !isDeepStrictEqual(grant.body, dataSent)) throw new Error("unverified_profile_field_request");
    }

    async function dispatch(ctx, role, action, path, body) {
        const op = operations().get(action);
        if (pending || !roleNames.includes(role) || ![patch, put, read, list, create, remove].includes(action) ||
            !Object.values(path).every(valid)) throw new Error("invalid_profile_field_target");
        const url = new URL(op.server + op.path.replace(/\{(\w+)\}/g, (_, key) => key === "workspaceId" ? ctx.workspaceId : path[key]));
        if (action === list) for (const [key, value] of Object.entries(query)) url.searchParams.set(key, String(value));
        pending = { role, action, url: url.href, body: structuredClone(body) };
        const [resource, method] = action.split(".");
        const args = action === list ? query : { ...path, ...(body && { body }) };
        const start = ctx.calls();
        try {
            const data = await ctx.clients[role].workspace(ctx.workspaceId)[resource][method](args);
            if (pending) throw new Error("missing_profile_field_wire_check");
            return data;
        } finally {
            pending = undefined;
            // Never keep profile attributes, free-form values or contact details.
            if (ctx.calls() > start && [read, patch, put].includes(action) && ctx.last().status >= 200 && ctx.last().status < 300) {
                ctx.last().response = {};
            }
        }
    }
    return { beforeRequest, execute: (ctx, actors) => probe(ctx, dispatch, admin, verify, actors, managerControls) };
}

async function probe(ctx, dispatch, admin, verify, verifiedActors, managerControls) {
    const { clients, workspaceId, workspace, prefix, mark, calls, last, project } = ctx;
    const settings = workspace.workspaceSettings;
    // A sweep supplies freshly verified actors. Only the standalone identity
    // step needs to write a projectless entry under baseline settings.
    const preverified = verifiedActors instanceof Map && roleNames.every((role) => valid(verifiedActors.get(role))) &&
        new Set(verifiedActors.values()).size === roleNames.length;
    if (!valid(workspaceId) || workspace.id !== workspaceId || !/^zz-sdk-test-\d{17}-$/.test(prefix) ||
        typeof admin !== "boolean" || (!preverified && (settings.lockTimeEntries !== null || settings.automaticLock !== null ||
        ["forceProjects", "forceTasks", "forceTags", "forceDescription"].some((key) => settings[key] !== false)))) {
        throw new Error("profile_field_baseline_required");
    }
    if (managerControls && (admin || verify || !preverified || ctx.observations?.().feature !== "capabilities-validation" ||
        ctx.explicitManagers || ctx.managerEntryVisibility !== "all" || settings.onlyAdminsSeeAllTimeEntries !== false)) {
        throw new Error("invalid_manager_control");
    }
    const name = prefix + (admin ? "profile-admin" : "profile");
    const field = { name, type: "TXT", entityType: "USER", required: false, status: "VISIBLE", onlyAdminCanEdit: admin };
    const baseline = new Map(), current = new Map(), measured = [];
    const counts = { supported: 0, restricted: 0, unknown: 0, mismatches: 0 };
    const owner = (action, path = {}, body) => dispatch(ctx, "owner", action, path, body);
    let customFieldId;

    async function inventory() {
        mark("profile-field-list");
        const fields = await owner(list);
        if (!Array.isArray(fields) || last().lastPage === false || fields.length >= 200) {
            throw new Error("profile_field_list_incomplete");
        }
        return fields;
    }
    function ours(item) {
        return item?.id === customFieldId && item.workspaceId === workspaceId &&
            item.name === name && item.type === "TXT" && item.entityType === "USER";
    }
    async function confirmOnlyField() {
        const fields = await inventory();
        if (fields.length !== 1 || !ours(fields[0]) || fields[0].required !== false ||
            fields[0].status !== "VISIBLE" || fields[0].onlyAdminCanEdit !== admin ||
            fields[0].workspaceDefaultValue != null) throw new Error("profile_field_controls_unconfirmed");
    }

    function projectedValue(item, userId, expected) {
        if ((item?.customFieldId ?? item?.customField?.id) !== customFieldId ||
            (item.customField?.id != null && item.customField.id !== customFieldId) ||
            (item.userId != null && item.userId !== userId) ||
            (item.customField?.workspaceId != null && item.customField.workspaceId !== workspaceId) ||
            (item.customFieldName != null && item.customFieldName !== name) ||
            (item.customFieldType != null && item.customFieldType !== "TXT") ||
            (expected === undefined ? item.value != null && item.value !== "" : item.value !== expected)) {
            throw new Error("profile_field_value_unconfirmed");
        }
        return { customFieldId: project(customFieldId), ...(item.userId && { userId: project(userId) }),
            ...(expected !== undefined && { value: expected }) };
    }

    // Compare only the built-in attributes writable through this PATCH in memory.
    // No email, credentials or security settings are inspected or projected.
    async function confirmProfile(userId, absent = false) {
        mark("profile-field-read");
        const profile = await owner(read, { userId });
        const values = profile?.userCustomFieldValues;
        if (!Array.isArray(values) || values.length > (absent ? 0 : 1) ||
            (profile.userId != null && profile.userId !== userId) ||
            (profile.workspaceId != null && profile.workspaceId !== workspaceId)) throw new Error("profile_scope_unconfirmed");
        const { name, imageUrl, weekStart, workCapacity, workingDays } = profile;
        const builtins = { name, imageUrl, weekStart, workCapacity, workingDays };
        if (!baseline.has(userId)) baseline.set(userId, builtins);
        if (!isDeepStrictEqual(baseline.get(userId), builtins)) throw new Error("profile_attributes_changed");

        const expected = absent ? undefined : current.get(userId);
        if (values.length) {
            last().response.userCustomFieldValues = [projectedValue(values[0], userId, expected)];
        } else {
            if (expected !== undefined) throw new Error("profile_field_value_missing");
            last().response.userCustomFieldValues = [];
        }
    }

    if ((await inventory()).length) throw new Error("existing_user_fields");
    const actors = preverified ? verifiedActors : await identify(ctx, clients.owner.workspace(workspaceId));
    for (const userId of actors.values()) await confirmProfile(userId, true);
    mark("profile-field-create");
    const created = await owner(create, {}, field);
    customFieldId = created?.id;
    if (last().status !== 201 || !valid(customFieldId) || [workspaceId, ...actors.values()].includes(customFieldId) ||
        !ours(created)) throw new Error("unverified_created_profile_field");

    try {
        for (const role of roleNames) for (const subject of ["self", "other"]) {
            const target = subject === "self" ? role : role === "member" ? "owner" : "member";
            const userId = actors.get(target);
            const facts = { subject, fieldType: "TXT", fieldTarget: "USER", requiredCustomField: false, onlyAdminCanEdit: admin };
            const requests = [{ action: put, entity: facts }, { action: patch, entity: facts }];
            // Only the editable PUT has a second predicted question. Use
            // its own synthetic value, inventory check and owner readback.
            if (managerControls && role.endsWith("_manager") && subject === "other") {
                requests.push({ action: put, entity: { ...facts, managerEntryVisibility: "all" } });
            }
            await confirmProfile(userId);
            for (const { action, entity } of requests) {
                await confirmOnlyField();
                const expected = verify && clients[role].workspace(workspaceId).can(action, {
                    role, plan: workspace.featureSubscriptionType, settings, entity,
                });
                const value = prefix + role.replace("_", "-") + "-" + subject + (action === patch ? "-patch" : "-put") +
                    (entity.managerEntryVisibility ? "-all" : "");
                const path = action === patch ? { userId } : { userId, customFieldId };
                const body = action === patch ? { userCustomFields: [{ customFieldId, value }] } : { value };
                const before = calls();
                mark("profile-field-attempt", { entity });
                let failure, receipt;
                try {
                    receipt = await dispatch(ctx, role, action, path, body);
                } catch (error) {
                    if (![400, 403, 404, 409, 422].includes(error?.statusCode)) throw error;
                    failure = error;
                }
                const row = last();
                if (calls() !== before + 1 || row.operationId !== operations().get(action).operationId || row.role !== role ||
                    (failure ? row.status !== failure.statusCode : !(row.status >= 200 && row.status < 300))) {
                    throw new Error("profile_operation_mismatch");
                }
                // Keep only the synthetic value and the existing projector's field ID.
                row.request.body = action === patch
                    ? { userCustomFields: [{ customFieldId: project(customFieldId), value }] } : { value };
                if (!failure) current.set(userId, value);
                await confirmProfile(userId);
                // PUT has an open response schema. An empty receipt does not
                // replace the owner readback, and any explicit IDs must agree.
                if ((receipt?.userId != null && receipt.userId !== userId) ||
                    (receipt?.workspaceId != null && receipt.workspaceId !== workspaceId)) {
                    throw new Error("profile_receipt_mismatch");
                }
                if (action === put && receipt?.customFieldId != null) {
                    row.response = projectedValue(receipt, userId, value);
                } else if (action === patch && Array.isArray(receipt?.userCustomFieldValues)) {
                    const items = receipt.userCustomFieldValues;
                    if (items.length > 1) throw new Error("profile_receipt_mismatch");
                    row.response.userCustomFieldValues = items.map((item) => projectedValue(item, userId, value));
                }
                row.observed = failure ? "field-unchanged" : "field-readback-confirmed";
                measured.push({ row, expected });
            }
        }
    } finally {
        await cleanup();
    }
    async function cleanup() {
        // Cleanup is authorized only by the original verified create receipt AND
        // the matching field in a fresh owner list. Never adopt another field.
        const fields = await inventory();
        if (fields.filter(ours).length !== 1 || fields.filter((item) => item.id === customFieldId).length !== 1) {
            throw new Error("profile_field_cleanup_unconfirmed");
        }
        mark("profile-field-cleanup");
        await owner(remove, { customFieldId });
        if ((await inventory()).some((item) => item.id === customFieldId || item.name === name)) {
            throw new Error("profile_field_not_removed");
        }
    }
    for (const userId of actors.values()) await confirmProfile(userId, true);
    for (const { row, expected } of measured) {
        row.case = "probe";
        const status = row.status === 403 ? "restricted" : row.status < 300 ? "supported" : "unknown";
        counts[status]++;
        if (verify && expected.status !== status) counts.mismatches++;
    }
    if (counts.mismatches) throw new Error("profile_predictions_changed");
    return counts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const flags = process.argv.slice(2);
    if (flags.some((flag) => !["--admin", "--verify"].includes(flag))) failRun(new Error("invalid_profile_flag"));
    else {
        const admin = flags.includes("--admin"), verify = flags.includes("--verify");
        const { execute, beforeRequest } = createProfileFieldProbe({ admin, verify });
        await runElevation(verify ? "capabilities-validation" : "capabilities", admin ? "profile-field-admin" : "profile-field",
            async (ctx) => { console.info("Profile field observations", await execute(ctx)); }, { beforeRequest }).catch(failRun);
    }
}
