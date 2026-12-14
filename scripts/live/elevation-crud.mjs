// Run one mode at a time. Targets are fresh objects. No users are added
// to groups or projects and no contact fields are sent.
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";

import { clockifyErrorDetail, getErrorCode } from "@apet97/clockify115-sdk/errors";
import { operations } from "@apet97/clockify115-sdk/operations";
import { looksLikeClockifyId } from "@apet97/clockify115-sdk/resolve";

import { failRun, roleNames, runElevation } from "./elevation.mjs";
import { withEmptyGroup } from "./elevation-empty-group.mjs";

const modes = ["named", "fields", "project-fields", "project-override", "scoped-project-field", "templates", "memberships"];
const expectedRole = { owner: "WORKSPACE_OWN", team_manager: "TEAM_MANAGER", project_manager: "PROJECT_MANAGER" };
const valid = (id) => typeof id === "string" && id.length === 24 && looksLikeClockifyId(id);
const field = { type: "TXT", entityType: "TIMEENTRY", required: false, status: "VISIBLE" };
const fieldFacts = { fieldTarget: "TIMEENTRY", fieldType: "TXT", requiredCustomField: false };

// Only classify words present in a 400/501 response. Do not record the
// message, echoed names or values, or infer a permission from a validation error.
function fieldDiagnostic(error, row) {
    if (error?.statusCode !== 400 || getErrorCode(error) !== "501") return;
    const detail = clockifyErrorDetail(error);
    const terms = [
        [/\b(?:all|every) projects?\b/i, "all-projects"],
        [/\bnot (?:assigned|attached|enabled|linked)\b/i, "not-linked"],
        [/\binactive\b/i, "inactive"],
        [/\b(?:visible|invisible|visibility)\b/i, "visibility"],
        [/\b(?:workspace|global)\b/i, "workspace"],
        [/\b(?:required|mandatory)\b/i, "required"],
        [/\bdefault\b/i, "default"],
        [/\bstatus\b(?!\s+code)/i, "status"],
    ];
    row.observed = "field-validation-" + (terms.find(([pattern]) => pattern.test(detail))?.[1] ?? "other");
    console.info("Field validation category", row.observed);
}

async function actors({ clients, workspaceId, prefix, mark }, owner) {
    mark("identity-roles");
    const users = await owner.users.list({ "include-roles": true, "page-size": 200 });
    const ids = new Map();
    for (const role of roleNames) {
        mark("identity-entry");
        const description = prefix + "identity-" + role.replace("_", "-");
        const entry = await clients[role].workspace(workspaceId).timeEntries.create({
            start: "2026-11-17T10:00:00Z", end: "2026-11-17T10:01:00Z", description, billable: false,
        });
        if (!valid(entry?.id) || entry.workspaceId !== workspaceId || entry.description !== description) {
            throw new Error("unverified_identity_entry");
        }
        try {
            const roles = users.find((u) => u.id === entry.userId)?.roles;
            if (!valid(entry.userId) || [...ids.values()].includes(entry.userId) || !Array.isArray(roles) ||
                (role === "member" ? roles.length !== 0 : !roles.some((r) => r.role === expectedRole[role]))) {
                throw new Error("incorrect_role_assignment");
            }
            ids.set(role, entry.userId);
        } finally {
            mark("cleanup-identity");
            await owner.timeEntries.delete({ timeEntryId: entry.id });
        }
    }
    return ids;
}

function check(record, expected) {
    if (!record || Object.entries(expected).some(([key, value]) => record[key] !== value)) {
        throw new Error("unexpected_fixture_state");
    }
    return record;
}

function checkBlankProject(project, allowed) {
    if (!Array.isArray(project.memberships) || project.memberships.some((m) =>
        !allowed.includes(m.userId) || m.membershipStatus !== "ACTIVE" || (m.targetId && m.targetId !== project.id)) ||
        project.clientId || project.tasks?.length) throw new Error("unexpected_project_assignment");
}

export async function probeCrud(context, mode, verifiedActors) {
    const { clients, workspaceId, workspace, mark, prefix, last, calls } = context;
    const settings = workspace.workspaceSettings;
    // The sweep already proved the four actors using every required field.
    // These modes never write time or change required-field policy.
    const batchFields = verifiedActors !== undefined && ["fields", "project-fields", "project-override", "scoped-project-field"].includes(mode) &&
        verifiedActors instanceof Map && roleNames.every((role) => valid(verifiedActors.get(role))) &&
        new Set(verifiedActors.values()).size === roleNames.length;
    if (!modes.includes(mode) || (!batchFields && (settings.automaticLock !== null || settings.lockTimeEntries !== null ||
        ["forceProjects", "forceTasks", "forceTags"].some((key) => settings[key] !== false))) ||
        (mode === "scoped-project-field" && (!valid(workspaceId) || !/^zz-sdk-test-\d{17}-$/.test(prefix)))) {
        throw new Error("unlocked_baseline_required");
    }
    const owner = clients.owner.workspace(workspaceId);
    const ids = batchFields ? verifiedActors : await actors(context, owner);
    const created = new Set();
    const rows = [];
    const checks = new Set();

    // Never discover a destructive target by name or fall back to an existing record.
    function claim(record, name, resource) {
        if (!valid(record?.id) || created.has(record.id) || record.workspaceId !== workspaceId ||
            record.name !== name || !name.startsWith(prefix)) throw new Error("unverified_created_fixture");
        created.add(record.id);
        checks.add(resource);
        return record.id;
    }

    for (const role of roleNames) {
        const ws = clients[role].workspace(workspaceId);
        const base = prefix + role.replace("_", "-");
        const projectFacts = { archived: false, visibility: "public", managed: role === "owner" };

        async function probe(action, entity, request) {
            const [resource, method] = action.split(".");
            const before = calls();
            mark("crud-attempt", { entity });
            let data;
            let failure;
            try {
                data = await ws[resource][method](request);
            } catch (error) {
                if (![400, 403, 404, 409, 422].includes(error?.statusCode)) throw error;
                failure = error;
            }
            const row = last();
            if (calls() !== before + 1 || row.role !== role || row.operationId !== operations().get(action).operationId ||
                (failure ? row.status !== failure.statusCode : !(row.status >= 200 && row.status < 300))) {
                throw new Error("operation_mismatch");
            }
            if (mode === "scoped-project-field") fieldDiagnostic(failure, row);
            rows.push(row);
            return { ok: !failure, data };
        }

        // A failed create should not prevent independently measuring read, rename and delete.
        async function named(resource, archived) {
            const name = base + "-" + resource + (archived ? "-archived" : "-active");
            const store = owner[resource];
            const made = !archived && await probe(resource + ".create", {}, { name });
            mark("setup-named");
            const target = made && made.ok ? made.data : await store.create({ name });
            const id = claim(target, name, resource);
            const ref = resource === "tags" ? { tagId: id } : { clientId: id };
            let deleted = false;
            try {
                check(target, { archived: false });
                if (archived) check(await store.update({ ...ref, name, archived: true }), { id, archived });
                const read = await probe(resource + ".get", { archived }, ref);
                if (read.ok) check(read.data, { id, archived });
                const patch = { ...ref, name: name + "-edit", archived };
                const edit = await probe(resource + ".update", { archived }, patch);
                if (edit.ok) check(edit.data, { id, archived, name: patch.name });
                deleted = (await probe(resource + ".delete", { archived }, ref)).ok;
            } finally {
                if (!deleted) {
                    mark("cleanup-named");
                    if (resource === "clients" && !archived) {
                        check(await store.update({ ...ref, name: name + "-cleanup", archived: true }), { id, archived: true });
                    }
                    await store.delete(ref);
                }
            }
        }

        async function group() {
            const name = base + "-empty";
            const made = await probe("userGroups.create", {}, { name });
            mark("setup-group");
            const target = made.ok ? made.data : await owner.userGroups.create({ name });
            const groupId = claim(target, name, "userGroups");
            async function confirmEmpty() {
                mark("check-empty-group");
                const groups = await owner.userGroups.list({ name, includeTeamManagers: true, "page-size": 200 });
                const group = groups.find((item) => item.id === groupId);
                if (!Array.isArray(group?.userIds) || group.userIds.length || group.teamManagers?.length ||
                    group.workspaceId !== workspaceId) throw new Error("group_not_confirmed_empty");
            }
            let deleted = false;
            try {
                await confirmEmpty();
                await probe("userGroups.list", { empty: true }, { name, "page-size": 200 });
                const edit = await probe("userGroups.update", { empty: true }, { groupId, name: name + "-edit" });
                if (edit.ok) check(edit.data, { id: groupId, name: name + "-edit" });
                await confirmEmpty();
                deleted = (await probe("userGroups.delete", { empty: true }, { groupId })).ok;
            } finally {
                if (!deleted) {
                    await confirmEmpty();
                    mark("cleanup-group");
                    await owner.userGroups.delete({ groupId });
                }
            }
        }

        // In profile D the new field source returned 404, then 400/501.
        // Only repeat unscored GETs of this newly claimed project. All
        // identity and empty-project checks still precede each mutation.
        async function readSource(projectId) {
            const delays = [1500, 3500];
            for (;;) {
                try {
                    return await owner.projects.get({ projectId });
                } catch (error) {
                    const delay = delays.shift();
                    if (!delay || (error?.statusCode !== 404 &&
                        !(error?.statusCode === 400 && getErrorCode(error) === "501"))) throw error;
                    await wait(delay);
                }
            }
        }

        // Re-read before archiving. A project that gained unrelated occupants must be left
        // alone, even if this run originally created it.
        async function dropProject(projectId, name, allowed) {
            mark("cleanup-project");
            const current = await readSource(projectId);
            check(current, { id: projectId, name, workspaceId, archived: false, public: true });
            checkBlankProject(current, allowed);
            if (current.template === true) await owner.projects.updateTemplate({ projectId, isTemplate: false });
            const closed = await owner.projects.update({ projectId, name, isPublic: true, archived: true });
            check(closed, { id: projectId, name, workspaceId, archived: true, public: true });
            const archived = await owner.projects.get({ projectId });
            check(archived, { id: projectId, name, workspaceId, archived: true, public: true });
            checkBlankProject(archived, allowed);
            await owner.projects.delete({ projectId });
        }

        async function withProject(run, emptyGroup) {
            mark("setup-project");
            const name = base + "-source";
            const source = await owner.projects.create({ name, isPublic: true });
            const projectId = claim(source, name, "projects");
            try {
                const project = Array.isArray(source.memberships) ? source : await readSource(projectId);
                check(project, { id: projectId, workspaceId, archived: false, public: true, template: false });
                checkBlankProject(project, [ids.get("owner")]);
                await run(projectId);
            } finally {
                // The list represents a group membership in the userId slot.
                // An exact match to this still-empty group is the sole exception.
                await emptyGroup?.verify();
                await dropProject(projectId, name, [ids.get("owner"), ...(emptyGroup ? [emptyGroup.groupId] : [])]);
            }
        }

        async function scopedProjectField(projectId) {
            const api = owner.customFields;
            const name = base + "-scoped";
            const request = { ...field, status: "INACTIVE", name };
            const defaultValue = name + "-sample";
            const options = { "entity-type": ["TIMEENTRY"], "page-size": 200 };
            async function inventory(project = false) {
                mark(project ? "project-field-list" : "workspace-field-list");
                async function read(filters) {
                    const values = await (project ? api.listForProject({ ...filters, projectId }) : api.listForWorkspace(filters));
                    if (!Array.isArray(values) || values.length >= 200 || last().lastPage === false) {
                        throw new Error("incomplete_field_list");
                    }
                    return values;
                }
                const values = await read(options);
                // The spec does not define an omitted status filter. Ask for
                // the exact state too if the unfiltered page lacks this name.
                if (values.some((item) => item.name === name)) return values;
                return [...values, ...await read({ ...options, status: project ? "VISIBLE" : "INACTIVE" })];
            }
            const previous = await inventory();
            if (previous.some((item) => item.name === name)) throw new Error("field_name_collision");
            mark("setup-inactive-field");
            const made = await api.createForWorkspace(request).catch((error) => {
                fieldDiagnostic(error, last());
                throw new Error("inactive_field_creation_failed");
            });
            if (last().status !== 201 || previous.some((item) => item.id === made?.id) ||
                [workspaceId, ...ids.values()].includes(made?.id)) throw new Error("unverified_new_field");
            const customFieldId = claim(made, name, "customFields");
            const ref = { projectId, customFieldId };
            const identity = { id: customFieldId, workspaceId, name, type: "TXT", entityType: "TIMEENTRY", required: false };
            function select(records, optional = false) {
                const matches = records.filter((item) => item.id === customFieldId || item.name === name);
                if (optional && matches.length === 0) return;
                if (matches.length !== 1) throw new Error("ambiguous_project_field");
                const current = check(matches[0], identity);
                const links = current.projectDefaultValues ?? [];
                if (!Array.isArray(links) || links.length > 1 || links.some((link) => link.projectId !== projectId)) {
                    throw new Error("unexpected_field_assignment");
                }
                return current;
            }
            async function confirm(attached) {
                mark("verify-field-project");
                const project = await readSource(projectId);
                check(project, { id: projectId, workspaceId, name: base + "-source", public: true, archived: false, template: false });
                checkBlankProject(project, [ids.get("owner")]);
                const workspaceField = select(await inventory());
                if (workspaceField.status !== "INACTIVE") throw new Error("inactive_field_unconfirmed");
                const local = select(await inventory(true), true);
                const overrides = [...(workspaceField.projectDefaultValues ?? []), ...(local?.projectDefaultValues ?? [])];
                if (attached) {
                    if (!local || !overrides.length || overrides.some((item) => item.value !== defaultValue ||
                        (item.status ?? local.status) !== "VISIBLE")) throw new Error("visible_override_unconfirmed");
                } else if (overrides.length || (local && local.status !== "INACTIVE")) {
                    throw new Error("project_field_absence_unconfirmed");
                }
                last().observed = attached ? "visible-project-default-confirmed" : "no-project-override";
            }
            try {
                check(made, identity);
                if (made.status !== "INACTIVE") throw new Error("inactive_field_unconfirmed");
                await confirm(false);
                mark("enable-project-field");
                const assigned = await api.updateForProject({ ...ref, status: "VISIBLE", defaultValue });
                check(assigned, identity);
                await confirm(true);
                const state = { ...projectFacts, ...fieldFacts, fieldStatus: "INACTIVE", fieldOverride: true };
                const removed = await probe("customFields.removeFromProject", state, ref);
                await confirm(!removed.ok);
            } catch (error) {
                fieldDiagnostic(error, last());
                throw error;
            } finally {
                // Consult the fresh receipt by ID and name. Never delete another
                // workspace field or one that acquired a second project.
                select(await inventory());
                mark("cleanup-inactive-field");
                await api.deleteForWorkspace({ customFieldId });
            }
        }

        async function fields(projectId) {
            const name = base + "-text";
            const request = { ...field, name };
            const made = !projectId && await probe("customFields.createForWorkspace", fieldFacts, request);
            mark("setup-field");
            const target = made && made.ok ? made.data : await owner.customFields.createForWorkspace(request);
            const customFieldId = claim(target, name, "customFields");
            let deleted = false;
            try {
                check(target, field);
                if (projectId) {
                    const facts = { ...projectFacts, ...fieldFacts };
                    const ref = { projectId, customFieldId };
                    await probe("customFields.listForProject", facts, { projectId, "entity-type": ["TIMEENTRY"], "page-size": 200 });
                    const override = mode === "project-override";
                    const defaultValue = name + "-default";
                    const patch = { ...ref, status: "VISIBLE", ...(override && { defaultValue }) };
                    const state = { ...facts, ...(override && { fieldOverride: true }) };
                    const linked = await probe("customFields.updateForProject", state, patch);
                    mark("setup-project-field");
                    const result = check(linked.ok ? linked.data : await owner.customFields.updateForProject(patch), { id: customFieldId });
                    if (override) {
                        const assigned = result.projectDefaultValues?.find((item) => item.projectId === projectId);
                        if (assigned?.value !== defaultValue) {
                            last().observed = "no-confirmed-project-default";
                            mark("verify-project-default");
                            const all = await owner.customFields.listForWorkspace({ name, "page-size": 200 });
                            const current = all.find((item) => item.id === customFieldId);
                            if (!current?.projectDefaultValues?.some((item) => item.projectId === projectId &&
                                item.value === defaultValue)) {
                                throw new Error("unverified_field_override");
                            }
                        }
                        last().observed = "synthetic-project-default-confirmed";
                    }
                    await probe("customFields.removeFromProject", { ...state, fieldStatus: "VISIBLE" }, ref);
                } else {
                    const patch = { customFieldId, name: name + "-edit", type: "TXT", status: "VISIBLE", required: false };
                    const update = await probe("customFields.updateForWorkspace", fieldFacts, patch);
                    if (update.ok) check(update.data, { id: customFieldId, name: patch.name, ...field });
                    deleted = (await probe("customFields.deleteForWorkspace", fieldFacts, { customFieldId })).ok;
                }
            } finally {
                if (!deleted) {
                    mark("cleanup-field");
                    await owner.customFields.deleteForWorkspace({ customFieldId });
                }
            }
        }

        async function templates(projectId) {
            const set = { projectId, isTemplate: true };
            const clear = { projectId, isTemplate: false };
            const enabled = await probe("projects.updateTemplate", { ...projectFacts, template: false }, set);
            mark("setup-template");
            if (!enabled.ok) await owner.projects.updateTemplate(set);
            const project = await owner.projects.get({ projectId });
            check(project, { id: projectId, workspaceId, archived: false, public: true, template: true });
            checkBlankProject(project, [ids.get("owner")]);
            const name = base + "-clone";
            const clone = await probe("projects.createFromTemplate", { ...projectFacts, template: true },
                { name, templateProjectId: projectId, isPublic: true });
            if (clone.ok) {
                const cloneId = claim(clone.data, name, "projects");
                await dropProject(cloneId, name, [ids.get("owner"), ids.get(role)]);
            }
            await probe("projects.updateTemplate", { ...projectFacts, template: true }, clear);
        }

        if (mode === "memberships") {
            await withEmptyGroup(context, async ({ groupId, verify }) => {
                const entity = { ...projectFacts, empty: true };
                const userGroups = { contains: "CONTAINS", ids: [groupId], status: "ACTIVE" };
                for (const method of ["setMembers", "updateMemberships"]) {
                    await withProject(async (projectId) => {
                        await verify();
                        const selection = method === "setMembers" ? { userIds: [], remove: false } : { memberships: [] };
                        await probe("projects." + method, entity, { projectId, ...selection, userGroups });
                        await verify();
                    }, { groupId, verify });
                }
            });
        } else if (mode === "named") {
            for (const resource of ["clients", "tags"]) {
                await named(resource, false);
                await named(resource, true);
            }
            await group();
        } else if (mode === "fields") {
            await fields();
        } else if (mode === "scoped-project-field") {
            await withProject(scopedProjectField);
        } else {
            await withProject(mode === "templates" ? templates : fields);
        }
    }

    // Read back all affected collections before making results eligible for the table.
    mark("cleanup-check");
    for (const resource of checks) {
        const filters = { name: prefix, "page-size": 200 };
        const queries = resource === "customFields" ? [() => owner.customFields.listForWorkspace(filters),
            ...(mode === "scoped-project-field" ? [() => owner.customFields.listForWorkspace({ ...filters, status: "INACTIVE" })] : [])]
            : resource === "userGroups" ? [() => owner.userGroups.list(filters)]
            : [false, true].map((archived) => () => owner[resource].list({ ...filters, archived }));
        for (const read of queries) {
            const items = await read();
            if (!Array.isArray(items) || last().lastPage === false || items.length >= 200 ||
                items.some((item) => created.has(item.id) || item.name?.startsWith(prefix))) throw new Error("cleanup_unconfirmed");
        }
    }
    for (const row of rows) row.case = "probe";
    const count = { probes: rows.length, accepted: rows.filter((r) => r.status >= 200 && r.status < 300).length,
        forbidden: rows.filter((r) => r.status === 403).length, cleanup: true };
    console.info(count);
    return count;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const mode = process.argv[2];
    if (process.argv.length !== 3 || !modes.includes(mode)) throw new Error("unknown_crud_mode");
    await runElevation("capabilities", "crud-" + mode, (ctx) => probeCrud(ctx, mode)).catch(failRun);
}
