import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { parse } from "yaml";

import { registeredCapabilities, roles } from "../generate-capabilities.mjs";
import { settingValues } from "./capability-settings.mjs";
import { timerInterval } from "./capability-requirements.mjs";
import { emulatorReference } from "./emulator-reference.mjs";
import { privileged } from "./operation-policy.mjs";

const root = new URL("../../", import.meta.url);
const read = (file) => readFileSync(new URL(file, root), "utf8");
const matrixFile = "spec/evidence/role-access-matrix.json";

// Each case keeps the SDK's zero-based row number. GitHub's line numbers are
// one-based and point to that row in the selected revision of the recording.
function recordings(base) {
    const cache = new Map();
    return (file) => {
        if (!cache.has(file)) {
            const text = read(file);
            const { rows, profiles, settings } = JSON.parse(text);
            const lines = text.split(/\r?\n/);
            const compact = lines[0].endsWith(',"rows":[');
            const start = compact ? 0 : lines.indexOf('  "rows": [');
            const links = [];
            for (let i = start + 1; i < lines.length && !lines[i].startsWith(compact ? "]}" : "  ]"); i++) {
                if (compact ? lines[i].startsWith("{") : lines[i] === "    {") {
                    links.push({ file, row: links.length, url: base + file + "#L" + (i + 1) });
                }
            }
            if (start < 0 || links.length !== rows.length) throw new Error("Cannot locate recording rows in " + file);
            cache.set(file, { rows, profiles, settings, links });
        }
        return cache.get(file);
    };
}

const reasons = {
    locked: "The entry falls in a locked period.",
    "force-timer": "Clockify returned 4030 for this request with Force timer enabled.",
    approved: "Clockify refused to change an entry in an approved period.",
    archived: "Clockify refused this entry on an archived project.",
    "required-field": "The entry lacked a required project.",
    "required-task": "The entry lacked a required task.",
    "required-tag": "The entry lacked a required tag.",
    "bulk-required-tag": "Clockify required a tag. This bulk PUT has no tagIds field. Use timeEntries.update with tagIds for each entry.",
    "required-description": "The entry lacked a required description.",
    "required-custom-field": "The entry lacked a required custom text field.",
    "required-number-field": "The entry lacked a required custom number field.",
    "required-typed-field": "The entry lacked a required custom field.",
    "task-without-project": "Clockify refused a task submitted without its project.",
    "entry-combination": "Clockify refused this combination of project access and task state.",
    "active-task": "Clockify refused to delete an active task. Mark it DONE first.",
    "active-project": "Clockify refused to delete an active project. Archive it first.",
    "active-client": "Clockify refused to delete an active client. Archive it first.",
    "visible-field": "Clockify refused to remove a workspace-visible field from this project.",
    "billable-change": "Clockify refused to change the entry from nonbillable to billable.",
    "billable-create": "Clockify refused to create a billable entry.",
    "cost-report": "Clockify refused the requested cost or profit measure with cost rates disabled.",
    "duplicate-requirement": "A required field was missing on the entry being duplicated.",
};

function reason(status, cause, http) {
    if (status === "supported") return null;
    return reasons[cause] ?? `Clockify refused this request under the recorded conditions (HTTP ${http}).`;
}

function quirk(operation, text, source) {
    if (!operation.quirks.some((note) => note.text === text)) operation.quirks.push({ text, url: source.url });
}

// Both writes returned success. Only the inventory reads establish when the
// field became required. These setup rows never become permission cases.
function requiredFieldExamples(byAction, recording, sources) {
    const create = byAction.get("customFields.createForWorkspace");
    const update = byAction.get("customFields.updateForWorkspace");
    const paired = new Map();
    for (const file of sources.filter(path => path.includes("/capabilities-sweep-reference-field-"))) {
        const { rows, links } = recording(file);
        const index = rows.findIndex(row => row.case === "entry-field-setup" &&
            row.operationId === create.operationId && row.request.body?.required === true);
        if (index < 0) continue;
        const [post, first, put, last] = rows.slice(index, index + 4);
        const { id, type, entityType, required } = post.response ?? {};
        const confirmed = (row, value) => row?.operationId === "listWorkspaceCustomFields" && row.status === 200 &&
            row.response?.some(field => field.id === id && field.type === type && field.required === value);
        if (!id || entityType !== "TIMEENTRY" || post.status !== 201 || required !== false ||
            !confirmed(first, false) || put?.operationId !== update.operationId || put.status !== 200 ||
            !put.request.path.endsWith("/" + id) || put.request.body?.required !== true ||
            put.response?.id !== id || put.response.required !== true || !confirmed(last, true)) {
            throw new Error("Cannot confirm required field transition in " + file);
        }
        paired.set(type, [links[index], links[index + 2]]);
    }
    for (const type of ["TXT", "NUMBER", "LINK", "DROPDOWN_SINGLE", "DROPDOWN_MULTIPLE", "CHECKBOX"]) {
        if (!paired.has(type)) throw new Error("Missing required field comparison for " + type);
    }
    const [created, updated] = paired.get("TXT");
    quirk(create, "For six time-entry field types, POST with required set to true returned an optional field. " +
        "The first list confirmed it. Update the field separately and check the result.", created);
    quirk(update, "PUT enabled the requirement after POST left the field optional. " +
        "The next workspace field list showed required set to true.", updated);
}

// These examples from docs/api-behavior.md require a matching recording.
// No raw request, response, or free-form OpenAPI note goes into the site.
function recordedExamples(byAction, recording) {
    function example(action, text, matches) {
        const operation = byAction.get(action);
        const receipt = operation.cases.find(({ status, entity, source }) =>
            status === "supported" && matches(recording(source.file).rows[source.row], entity));
        if (!receipt) throw new Error("Missing recording for " + action + " example " + text);
        quirk(operation, text, receipt.source);
    }

    for (const action of ["projects.create", "projects.update", "projects.createFromTemplate"]) {
        example(action, "Write visibility as isPublic. The response calls it public.",
            ({ request, response }) => typeof request.body?.isPublic === "boolean" && request.body.isPublic === response?.public);
    }
    for (const action of ["timeOffPolicies.create", "timeOffPolicies.update", "holidays.create", "holidays.update"]) {
        example(action, "Send users and userGroups as filters. Read userIds and userGroupIds as arrays.",
            ({ request: { body }, response }) => body?.users?.ids && body.userGroups?.ids &&
                Array.isArray(response?.userIds) && Array.isArray(response.userGroupIds));
    }
    for (const action of ["invoiceItems.create", "invoiceItems.delete"]) {
        example(action, "The response contains the invoice, including its status and amount.",
            ({ response }) => response?.status === "UNSENT" && response.amount === 0);
    }
    for (const kind of ["Created", "Updated", "Deleted"]) {
        example("entityChangesExperimental.list" + kind, "The request uses limit for page size and the response is an array.",
            ({ request, response }) => request.query.limit && Array.isArray(response));
    }
    example("timeEntries.create", "Omitting end started a timer. The response had a null end and duration.",
        ({ request, response }) => request.body && !request.body.end && response?.timeInterval?.end === null &&
            response.timeInterval.duration === null);
    example("timeEntries.create", "An archived project was accepted in this recorded case.",
        (_, entity) => entity.archived === true);
    example("timeEntries.create", "Starting a timer succeeded even with a required custom field omitted.",
        ({ observed, response }, entity) => entity.requiredCustomField && entity.mode === "timer" &&
            observed === "omission-accepted" && response?.timeInterval?.end === null);
    example("timeEntries.createForUser", "Write customFields and read customFieldValues.",
        ({ request, response }) => request.body?.customFields?.length && response?.customFieldValues?.length);
    example("timeEntries.updateForUser", "Sending end by PATCH stopped the running timer.",
        ({ request, response }) => request.body?.end && response?.timeInterval?.end);
    example("timeEntries.startTimer", "Despite its SDK name, this PUT bulk edits entries using an array of replacements.",
        ({ request, response }) => Array.isArray(request.body) && Array.isArray(response));
    example("timeEntries.getMultipleTimeEntries", "This POST reads a batch of entries and returns an array.",
        ({ response }) => Array.isArray(response));
    example("timeEntries.deleteMany", "The request repeated time-entry-ids. Clockify returned both deleted entries.",
        ({ request, observed }) => request.query["time-entry-ids"]?.length === 2 && observed === "both-entries-absent-returned-2");
    example("timeEntries.markInvoiced", "Clockify accepted the change. A subsequent read did not expose the flag.",
        ({ observed }) => observed === "accepted-flag-not-exposed");
    example("timeOff.list", "Look for the requests array and its count in the response object.",
        ({ response }) => Array.isArray(response?.requests) && typeof response.count === "number");
    example("timeOffPolicies.delete", "Deleting the archived policy returned HTTP 200.",
        ({ status }, entity) => entity.archived === true && status === 200);
    example("expenseCategories.delete", "Deleting the archived category returned HTTP 204.",
        ({ status }, entity) => entity.archived === true && status === 204);
    example("expenses.update", "The changeFields selector limited the update to NOTES.",
        ({ request }) => request.body?.changeFields === "NOTES");
    example("expenses.downloadReceipt", "Clockify recompressed the uploaded PNG receipt.",
        ({ observed }) => observed === "recompressed-test-png");
    example("invoiceItems.import", "An import with zero matching entries succeeded and returned an invoice with no items.",
        ({ observed, response }) => observed === "unsent-zero-lines-no-imports" && response?.items?.length === 0);
    example("invoices.export", "The recorded export returned a nonempty file. The recording discards the file contents.",
        ({ observed }) => observed === "nonempty-export-discarded");
    example("scheduling.getUserCapacity", "A request for another user’s capacity returned HTTP 200 with an empty body.",
        ({ status, observed }, entity) => entity.subject === "other" && status === 200 && observed === "empty-body");
    example("scheduling.createRecurring", "Omitting recurringAssignment created one assignment in a one-element array.",
        ({ request, response }) => request.body && !request.body.recurringAssignment && response?.length === 1);
    example("scheduling.updateRecurring", "The PATCH selected one assignment with seriesUpdateOption set to THIS_ONE.",
        ({ request }) => request.body?.seriesUpdateOption === "THIS_ONE");
    example("scheduling.publish", "Publishing targets a date range. The recorded request set notifyUsers to false.",
        ({ request: { body } }) => body?.start && body.end && body.notifyUsers === false);
    example("scheduling.listPerProject", "The request used start, end and pageSize in the POST body.",
        ({ request: { body } }) => body?.start && body.end && body.pageSize);
    example("reports.detailed", "The detailed report returned its entries under lowercase timeentries.",
        ({ response }) => Array.isArray(response?.timeentries));
    example("reports.summary", "Grouping by project and task returned a groupOne array with nested children.",
        ({ request, response }) => request.body?.summaryFilter?.groups?.join() === "PROJECT,TASK" &&
            Array.isArray(response?.groupOne?.[0]?.children));
    example("reports.weekly", "A full week ending at 23:59:59.999Z returned seven rows in totalsByDay.",
        ({ request, response }) => request.body?.dateRangeEnd?.endsWith("T23:59:59.999Z") && response?.totalsByDay?.length === 7);
    example("webhooks.searchLogs", "The first delivery log page uses page=0 and the size parameter.",
        ({ request }) => request.query.page === "0" && request.query.size);
    example("webhooks.updateToken", "The PATCH rotated the webhook token. A separate check confirmed the change.",
        ({ observed }) => observed === "changed-and-confirmed");
    example("customFields.updateForProject", "The project override used only defaultValue and status.",
        ({ observed, request }) => observed === "synthetic-project-default-confirmed" &&
            Object.keys(request.body).sort().join() === "defaultValue,status");
    example("memberProfiles.update", "Write userCustomFields and read userCustomFieldValues.",
        ({ observed, request, response }) => observed === "field-readback-confirmed" &&
            request.body?.userCustomFields && response?.userCustomFieldValues);
    example("users.updateUserCustomFieldValue", "Updating a value via PUT returned HTTP 201. A read confirmed the change.",
        ({ observed, status }) => status === 201 && observed === "field-readback-confirmed");
}

function historicalExamples(byAction, matrix) {
    // Validation errors may illustrate a wire quirk even when they say
    // nothing about access. Only the compiler can admit a permission case.
    function note(action, scenario, role, profile, status, text, observed) {
        const operation = byAction.get(action);
        const index = matrix.rows.findIndex((r) => r.case === scenario && r.role === role && r.profile === profile &&
            r.status === status && r.method === operation.method && r.route.split("?")[0] === operation.path &&
            (observed === undefined || r.observed === observed));
        if (index < 0) throw new Error("Missing recording for " + scenario);
        quirk(operation, text, matrix.links[index]);
    }
    note("tasks.create", "task.create_duplicate_name", "owner", "a", 400,
        "Reusing a task name on the same project returned HTTP 400.");
    note("projects.list", "projects.list_hydrated", "member", "a", 200,
        "With hydrated=true the project list embedded tasks.", "sees_joined+public,tasks_embedded");
    note("timeEntries.listForUser", "entries.list_own_hydrated", "member", "a", 200,
        "The hydrated list included project and task names.", "project_and_task_named");
    note("timeEntries.get", "entry.get_in_approved_week", "member", "a", 200,
        "An entry in an approved week read as unlocked with no approval request.", "not_locked,no_approval_request");
    note("timeEntries.create", "entry.create_in_approved_week", "member", "a", 201,
        "A member could add an entry to an approved week.");
    note("timeEntries.delete", "entry.delete_in_approved_week", "member", "a", 403,
        "Deleting a member’s entry in an approved week returned HTTP 403.");
    note("timeEntries.create", "timer.start_without_task", "member", "b", 201,
        "A member could start a timer without a task even with required tasks enabled.");
    note("timeEntries.updateForUser", "timer.stop_without_task", "member", "b", 400,
        "Stopping the timer without a task returned HTTP 400 with required tasks enabled.");
    note("timeEntries.listInProgress", "entries.in_progress", "member", "d", 403,
        "A member limited to their own entries received HTTP 403 on the workspace timer list.");
    note("reports.detailed", "report.detailed_everyone", "member", "d", 200,
        "A request for everyone succeeded but only returned the member’s own rows.", "own_rows_only");
    note("approvals.resubmit", "approval.resubmit_own_without_type", "owner", "a", 400,
        "Resubmitting without type returned HTTP 400. Send TIMESHEET or EXPENSE.");
    note("approvals.resubmitForUser", "approval.resubmit_for_other_without_type", "owner", "a", 400,
        "Resubmitting for another user without type returned HTTP 400. Send TIMESHEET or EXPENSE.");
    note("invoices.updateStatus", "invoice.status_paid", "owner", "a", 400,
        "Setting PAID directly returned HTTP 400. Record a payment instead.");
    note("invoices.get", "invoice.get_unknown", "owner", "a", 400,
        "An unknown invoice ID returned HTTP 400 to the owner.");
    note("webhooks.get", "webhook.get_unknown", "owner", "a", 400,
        "An unknown webhook ID returned HTTP 400 to the owner.");
    note("workspaces.updateUserStatus", "user.status_set", "owner", "a", 400,
        "Submitting the member’s current status again returned HTTP 400 to the owner.");
    note("tasks.list", "tasks.list_public", "member", "b", 403,
        "With project information hidden, a member received HTTP 403 even for a public project’s tasks.");
    note("users.list", "users.list", "member", "e", 403,
        "A member received HTTP 403 when access to team information was disabled.");
    note("userGroups.list", "groups.list", "member", "e", 403,
        "A member received HTTP 403 when access to team information was disabled.");
    note("auditLogReport.search", "audit_log.search", "owner", "a", 401,
        "The trial workspace owner received HTTP 401. This response does not establish a role restriction.");
}

/** Generate the public reference offline, with the SDK compiler deciding which observations qualify. */
export function buildBehaviorReference({ revision = "main", agreement } = {}) {
    if (typeof revision !== "string" || revision.split("/").some((part) => !/^[\w-][\w.-]*$/.test(part))) {
        throw new TypeError("Use a Git revision such as main, a release tag or a commit hash.");
    }
    const { version, repository } = JSON.parse(read("wrapper/package.json"));
    const base = repository.url.replace(/\.git$/, "") + "/blob/" + revision + "/";
    const recording = recordings(base);
    const compiled = registeredCapabilities();
    const planFile = "spec/evidence/capability-plans.json";
    const roleFile = "spec/evidence/capability-roles.json";
    const settingsFile = "spec/evidence/capability-settings.json";
    const tables = new Map([planFile, roleFile, settingsFile].map(file => [file, read(file).split("\n")]));
    function reference(file, key) {
        const line = tables.get(file).findLastIndex(s => s.startsWith("    " + JSON.stringify(key) + ":"));
        if (line === -1) throw new Error("Missing reference for " + key);
        return base + file + "#L" + (line + 1);
    }
    function receipt(text) {
        const [file, row] = text.split("#rows/");
        const link = recording(file).links[Number(row)];
        if (!link) throw new Error("Missing recording for " + text);
        return link;
    }
    // Link to each side of the controlled comparison, including a changed
    // saved interval when the two HTTP responses alone look identical.
    function settingPairs(proof) {
        const pairs = {};
        for (const [name, example] of Object.entries({ ...proof.relevant, ...proof.irrelevant })) {
            const byRole = example.role ? { [example.role]: example.rows } : example;
            pairs[name] = Object.entries(byRole).map(([role, indices]) => ({
                role, observations: indices.map(([file, i]) => {
                    const { rows, settings, links } = recording(compiled.settings.sources[file]);
                    const row = rows[i];
                    const value = settingValues(settings[row.settings])[name];
                    if (value === undefined || row.role !== role) throw new Error("Unconfirmed comparison for " + name);
                    const timing = timerInterval(rows, i);
                    return { value, http: row.status, source: links[i], ...(timing && { savedSeconds: timing.saved / 1000 }) };
                }),
            }));
        }
        return pairs;
    }
    const { paths } = parse(read("spec/corrected/clockify.corrected.openapi.yaml"));
    const catalog = JSON.parse(read("spec/surface/operation-parity.json"));
    const operations = catalog.operations.map(({ sdk, operationId, method, path }) => {
        const action = sdk.slice("client.".length);
        const summary = action === "timeEntries.deleteMany" ? "Delete selected time entries for a user" :
            paths[path][method.toLowerCase()].summary ?? privileged[operationId];
        const plan = compiled.plans.requirements[action], role = compiled.roleLimits[action];
        // These receipts corroborate the plan boundary. They cannot establish
        // which roles can use the operation on a workspace with that feature.
        const { excluded } = compiled.settings;
        const planDenial = excluded.action === action ? {
            url: reference(planFile, excluded.source.split("/").at(-1)),
            responses: excluded.responses.map(({ role, source }) => {
                const link = receipt(source);
                const { plan, status: http } = recording(link.file).rows[link.row];
                return { role, plan, http, source: link };
            }),
        } : undefined;
        const proof = compiled.settings.actions[action];
        const limits = role && {
            url: reference(roleFile, role.source.split("/").at(-1)),
            recovery: role.recovery,
            ...(role.subject && { subject: role.subject }),
            roles: Object.entries(role.cases).map(([actor, row]) => ({ actor, source: receipt(row) })),
        };
        const policy = compiled.creation[action];
        const creation = policy && {
            url: reference(roleFile, action),
            controls: policy.pairs.map(({ cases, ...pair }) => ({
                ...pair, disabled: receipt(cases[0]), enabled: receipt(cases[1]),
            })),
        };
        const comparison = {
            url: reference(settingsFile, action), relevant: Object.keys(proof.relevant),
            irrelevant: Object.keys(proof.irrelevant), untested: proof.untested, pairs: settingPairs(proof),
        };
        return { action, operationId, method, path, summary, cases: [], historical: [], quirks: [],
            requirement: { ...plan, url: reference(planFile, action) }, planDenial, limits, comparison, creation };
    });
    const byAction = new Map(operations.map((operation) => [operation.action, operation]));
    const settings = {};
    const ids = compiled.profiles.map((profile) => {
        const digest = createHash("sha256").update(JSON.stringify(profile.settings)).digest("hex");
        const id = "profile-" + digest.slice(0, 12);
        settings[id] = profile.settings;
        return id;
    });
    for (const [action, role, profile, entity, status, file, row, cause, caller, ownerPolicy] of compiled.rows) {
        const operation = byAction.get(action);
        const { plan, region } = compiled.profiles[profile];
        const { rows, links } = recording(compiled.sources[file]);
        const source = links[row];
        const http = rows[row].status;
        const explanation = action === "timeEntries.startTimer" && cause === "required-tag" ? "bulk-required-tag" : cause;
        operation.cases.push({
            role, plan, region, entity, settingsId: ids[profile], status, http, reason: reason(status, explanation, http), source,
            ...(caller !== undefined && { caller: links[caller], ownerPolicy }),
        });
        if (reasons[explanation]) quirk(operation, reasons[explanation], source);
    }
    const matrix = recording(matrixFile);
    for (const [action, profile, scenario, statuses, codes] of compiled.historical) {
        const operation = byAction.get(action);
        for (const [i, role] of roles.entries()) {
            const http = statuses[i];
            if (http == null) continue;
            const row = matrix.rows.findIndex((r) => r.case === scenario && r.profile === profile && r.role === role &&
                r.status === http && r.method === operation.method && r.route.split("?")[0] === operation.path);
            if (row < 0) throw new Error("Missing historical receipt for " + scenario);
            const status = http === 403 ? "restricted" : "supported";
            const cause = { 4005: "approved", 1003: "locked" }[codes?.[i]];
            operation.historical.push({
                role, plan: compiled.plan, profile, description: matrix.profiles[profile], scenario,
                status, http, reason: reason(status, cause, http), source: matrix.links[row],
            });
        }
    }
    // A successful PATCH alone does not establish that the requested
    // interval was saved. Link the exact counterexample, outside cases.
    const stop = "timeEntries.updateForUser";
    for (const [source, index] of compiled.settings.actions[stop].relevant.durationFormat?.rows ?? []) {
        const { rows, settings: profiles, links } = recording(compiled.settings.sources[source]);
        const timing = timerInterval(rows, index);
        if (!timing || timing.requested === timing.saved) continue;
        const format = profiles[rows[index].settings].durationFormat;
        quirk(byAction.get(stop), `With ${format} duration, a ${timing.requested / 1000}-second timer stop returned HTTP 200 ` +
            `and saved ${timing.saved / 1000} seconds. Check the returned end time.`, links[index]);
    }
    recordedExamples(byAction, recording);
    requiredFieldExamples(byAction, recording, compiled.sources);
    historicalExamples(byAction, matrix);
    const recordedSettings = Object.fromEntries(compiled.profiles.flatMap((profile, i) =>
        profile.recordedSettings ? [[ids[i], profile.recordedSettings]] : []));
    return { version, operations, settings, recordedSettings,
        ...(agreement && { emulator: emulatorReference(agreement, base, recording) }) };
}
