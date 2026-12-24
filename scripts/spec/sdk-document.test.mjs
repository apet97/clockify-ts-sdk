// What the finished SDK document says, compared with itself and with the recordings.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { ROOT, parseSpec } from "../official-openapi-report.mjs";
import { buildModel } from "../sdk-codegen/model.mjs";
import { derivationPools, recordings } from "../model/recordings.mjs";
import { splitOf } from "../twin/split.mjs";
import { SDK_SPEC } from "./refinements.mjs";

const doc = parseSpec(readFileSync(ROOT + "/" + SDK_SPEC, "utf8"), SDK_SPEC);
const schemas = doc.components.schemas;
const deref = schema => schema?.$ref ? deref(schemas[schema.$ref.split("/").pop()]) : schema?.allOf?.length === 1 ? deref(schema.allOf[0]) : schema;
/** A recording that keeps only sizes shortens its answers, for example the list [null] to null, so it says nothing about a type. */
const shortened = cassette => /Only sizes and days are kept/.test(JSON.parse(readFileSync(ROOT + "/" + cassette, "utf8")).description);
const rows = (from = () => true) => [...recordings().runs([...derivationPools, "measured"])].filter(({ record }) => from(record.cassette) && !shortened(record.cassette))
    .flatMap(({ run }) => run.rows);
/** The successful answers of the operations, or of all. */
let answers;
const replies = (...operations) => (answers ??= rows().filter(row => row.status >= 200 && row.status < 300 && row.response !== null && typeof row.response === "object"))
    .filter(row => !operations.length || operations.includes(row.operationId)).map(row => row.response);
const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
/** What a request may hold comes from a recording that does not score the twin (scripts/twin/split.mjs). */
const tuning = file => splitOf(file) === "tuning";

test("each page number and page size in a query is an integer", () => {
    const paging = new Set(["page", "page-size", "pageSize", "limit", "size"]);
    const found = Object.entries(doc.paths).flatMap(([path, item]) => Object.entries(item).flatMap(([method, operation]) =>
        (operation?.parameters ?? []).map(p => p.$ref ? doc.components.parameters[p.$ref.split("/").pop()] : p)
            .filter(p => p.in === "query" && paging.has(p.name))
            .map(p => [method + " " + path + " " + p.name, deref(p.schema).type])));
    assert.ok(found.length > 50, "the check reads the paging parameters");
    assert.deepEqual(found.filter(([, type]) => type !== "integer"), []);
});

test("each time entry type names one list of values, and a write takes the recorded part of it", () => {
    const entryType = schemas.TimeEntryType.enum;
    const others = [];
    const visit = (schema, at) => {
        if (!schema || typeof schema !== "object") return;
        const values = schema.enum;
        if (Array.isArray(values) && values.includes("REGULAR") && at !== "TimeEntryType" &&
            JSON.stringify(values) !== '["REGULAR","BREAK"]') others.push(at);
        for (const [key, value] of Object.entries(schema)) visit(value, at + "/" + key);
    };
    for (const [name, schema] of Object.entries(schemas)) visit(schema, name);
    assert.deepEqual(others, [], "a second list beside TimeEntryType");
    for (const name of ["TimeEntry", "TimeEntriesTimeEntry", "TimeEntryDtoImplV1", "TimeEntryWithRatesDtoV1", "TimeEntryInfoDto", "TimeEntryDto"]) {
        assert.equal(deref(schemas[name].properties.type), schemas.TimeEntryType, name);
    }
    // Clockify's own document has no type on the row of a report. Every row that a recording keeps whole has one.
    const reported = rows().flatMap(row => row.response?.timeentries ?? []).filter(entry => "approvalRequestId" in entry);
    assert.ok(reported.length > 1000, "the check reads the recorded report rows: " + reported.length);
    assert.deepEqual([...new Set(reported.map(entry => entry.type))].sort(), ["BREAK", "REGULAR", "TIME_OFF"]);
    const recorded = new Set();
    const collect = value => {
        if (!value || typeof value !== "object") return;
        if (value.timeInterval && typeof value.type === "string") recorded.add(value.type);
        for (const item of Object.values(value)) collect(item);
    };
    for (const row of rows()) collect(row.response);
    assert.deepEqual([...recorded].sort(), ["BREAK", "HOLIDAY", "REGULAR", "TIME_OFF"]);
    assert.ok([...recorded].every(type => entryType.includes(type)));
});

test("the row of a detailed or an expense report declares the names that Clockify sends", () => {
    // Clockify's own document says id or get_id, and locked. The answers say _id and isLocked: live-approval-columns.json row 9 and
    // reads-uncalled-project-manager.json row 5. With a declared id, a table by row.id keeps one row and drops the others.
    for (const [schema, list, least, more] of [["TimeEntryDto", "timeentries", 1000, []], ["ExpenseReportDtoV1", "expenses", 300, ["currency", "taskName", "clientName"]]]) {
        const { properties } = schemas[schema], sent = replies("generateDetailedReport", "generateDetailedReportV1").flatMap(reply => reply[list] ?? []);
        for (const [name, type] of [["_id", "string"], ["isLocked", "boolean"], ...more.map(name => [name, "string"])]) {
            const values = sent.map(row => row[name]).filter(value => value != null);
            assert.ok(values.length > (more.includes(name) ? 0 : least) && values.every(value => typeof value === type), name + ": " + values.length);
            assert.equal(properties[name]?.type, type, schema + "." + name);
        }
        for (const name of ["id", "get_id", "locked"]) {
            assert.ok(!sent.some(row => name in row), name);
            assert.equal(properties[name], undefined, schema + "." + name);
        }
    }
});

test("the totals of an attendance report are one object", () => {
    const sent = replies("generateAttendanceReport").map(reply => reply.totals).filter(totals => totals !== undefined);
    assert.ok(sent.length > 100 && sent.every(isObject), "recorded totals: " + sent.length);
    const { type, properties } = deref(schemas.AttendanceReportResponse.properties.totals);
    assert.equal(type, "object");
    for (const totals of sent.filter(totals => "capacity" in totals)) for (const key of Object.keys(totals)) assert.ok(properties[key], "totals." + key);
});

test("the currency of a hydrated project is an object with its ID and its code", () => {
    const sent = replies("getProjectById", "getWorkspaceProjects").flat().map(project => project.currency).filter(currency => currency != null);
    assert.ok(sent.length > 20, "recorded currencies: " + sent.length);
    for (const currency of sent) assert.deepEqual(Object.keys(currency).sort(), ["code", "id"]);
    assert.deepEqual([schemas.Project.properties.currency.type, schemas.Project.properties.currency.required], ["object", ["code", "id"]]);
});

test("a custom field value on an entry has a type of the field, not of the place that set it", () => {
    const kinds = new Set(replies().flat().flatMap(entry => entry?.timeInterval ? entry.customFieldValues ?? [] : []).map(value => value.type).filter(Boolean));
    assert.ok(kinds.has("TXT") && kinds.has("DROPDOWN_SINGLE"), [...kinds].join());
    for (const name of ["TimeEntriesCustomFieldValueDto", "CustomFieldValueDtoV1"]) {
        const declared = deref(schemas[name].properties.type).enum;
        assert.deepEqual([...kinds].filter(kind => !declared?.includes(kind)), [], name);
    }
});

test("each answer to a create declares the ID that it always holds", () => {
    const creates = buildModel(doc).operations.filter(operation => operation.expectsId);
    assert.ok(creates.length > 20, "the check reads the creates");
    // The effects-* recordings keep only the fields that they compare.
    const whole = rows(file => !file.includes("/effects-")).filter(row => row.status >= 200 && row.status < 300 && row.response);
    for (const { operationId } of creates) {
        const answer = Object.values(doc.paths).flatMap(item => Object.values(item)).find(operation => operation?.operationId === operationId).responses;
        const response = answer[201] ?? answer[200], { content } = response.$ref ? doc.components.responses[response.$ref.split("/").pop()] : response;
        assert.ok(deref(content["application/json"].schema).required?.includes("id"), operationId);
        for (const { response: { id } } of whole.filter(row => row.operationId === operationId)) assert.equal(typeof id, "string", operationId);
    }
});

test("a viewer of a shared report is an ID in the answer to a write, and an ID with a name in the list", () => {
    const viewers = reports => reports.flatMap(report => [...report.visibleToUsers ?? [], ...report.visibleToUserGroups ?? []]);
    const written = viewers(replies("postWorkspacesWorkspaceIdSharedReports", "putWorkspacesWorkspaceIdSharedReportsSharedReportId"));
    const listed = viewers(replies("getWorkspacesWorkspaceIdSharedReports").flatMap(reply => reply.reports ?? []));
    assert.ok(written.length > 3 && written.every(viewer => typeof viewer === "string"), "written: " + written.length);
    assert.ok(listed.length > 3 && listed.every(viewer => typeof viewer.id === "string" && typeof viewer.name === "string"), "listed: " + listed.length);
    for (const name of ["visibleToUsers", "visibleToUserGroups"]) {
        assert.equal(schemas.SharedReport.properties[name].items.type, "string", name);
        assert.deepEqual(schemas.SharedReportListItem.properties[name].items.required, ["id", "name"], name);
    }
});

test("the role of a listed user takes the values that the recordings show", () => {
    const role = deref(schemas.UserDtoV1.properties.roles.items);
    const recorded = new Set(rows().filter(row => row.operationId === "findWorkspaceUsers" && Array.isArray(row.response))
        .flatMap(row => row.response.flatMap(user => (user?.roles ?? []).map(item => item.role))));
    assert.deepEqual(role.properties?.role?.enum?.toSorted(), [...recorded].sort());
});

test("the reply to a role grant has the recorded shape", () => {
    const grants = rows().filter(row => row.operationId === "giveUserManagerRole" && row.status === 201 && Array.isArray(row.response))
        .flatMap(row => row.response).filter(grant => grant.role !== undefined);
    assert.ok(grants.some(grant => grant.role.source === null) && grants.some(grant => grant.role.source?.type === "USER_GROUP"));
    const role = deref(schemas.RoleAssignmentDtoV1.properties.role);
    assert.equal(role.type, "object");
    for (const grant of grants) for (const key of Object.keys(grant.role)) assert.ok(role.properties[key], "role." + key);
    assert.equal(role.properties.source.nullable, true);
});

// Each rule below is a sentence of the description and an answer in the recordings.
test("the descriptions tell the rules that Clockify's refusals name", () => {
    const operation = id => Object.values(doc.paths).flatMap(item => Object.values(item)).find(op => op?.operationId === id);
    const refused = (path, text) => rows().filter(row => row.status === 400 && (row.path ?? row.request?.path ?? "").endsWith(path) &&
        row.response?.message?.includes(text)).length;
    const weekly = "Please select date range of exactly 7 days for weekly report";
    const days = "dateRangeStart must be at the beginning of a day, and dateRangeEnd must be at the end of a day";
    const size = "Maximum page size is 201";
    assert.ok(refused("/reports/weekly", weekly) > 0);
    assert.ok(operation("generateWeeklyReport").description.includes(weekly));
    // The tool of this report is at its size budget, so the fields tell its rules, not the operation.
    assert.ok(refused("/reports/attendance", days) > 0);
    assert.match(schemas.AttendanceReportRequest.properties.dateRangeStart.description, /^First millisecond of a day/);
    assert.match(schemas.AttendanceReportRequest.properties.dateRangeEnd.description, /^Last millisecond of a day/);
    assert.ok(refused("/reports/attendance", size) > 0);
    assert.ok(schemas.AttendanceFilter.properties.pageSize.description.includes("At most 201"));
});

test("a shared report: its create and its update declare every field that an accepted request sends, and the update needs the name alone", () => {
    const path = "/workspaces/{workspaceId}/shared-reports", bodyOf = operation => deref(operation.requestBody.content["application/json"].schema);
    const create = bodyOf(doc.paths[path].post), update = bodyOf(doc.paths[path + "/{sharedReportId}"].put);
    const all = rows(tuning).filter(row => (row.route ?? row.path)?.startsWith(path) && row.status === 200 && row.request?.body);
    const sent = method => all.filter(row => row.method === method).map(row => Object.keys(row.request.body));
    for (const [method, schema] of [["POST", create], ["PUT", update]]) {
        const fields = new Set(sent(method).flat());
        for (const field of ["fixedDate", "visibleToUsers", "visibleToUserGroups"]) assert.ok(fields.has(field), method + " " + field);
        assert.deepEqual([...fields].filter(field => !Object.hasOwn(schema.properties, field)), [], method);
    }
    assert.deepEqual(update.required, ["name"]);
    assert.ok(sent("PUT").some(fields => fields.join() === "name"), "an update with the name alone is recorded");
});

test("the time unit of a policy: every accepted create sends it, and a create without it is refused with its values", () => {
    const creates = rows().filter(row => row.method === "POST" && row.request?.body && /\/time-off\/policies$/.test(row.path));
    const accepted = creates.filter(row => row.status === 201);
    assert.ok(accepted.length > 10);
    assert.deepEqual([...new Set(accepted.map(row => row.request.body.timeUnit))].sort(), ["DAYS", "HOURS"]);
    const refusal = "You entered invalid value for field : 'timeUnit'. Value must be from the following set: [DAYS, HOURS]";
    const refused = creates.filter(row => row.response?.message === refusal);
    assert.ok(refused.length > 10);
    // Three of them send null, an empty text or a value that is no unit (live-policy-writes.json rows 33, 34 and 36).
    for (const { status, response, request } of refused) assert.deepEqual([status, response.code, ["DAYS", "HOURS"].includes(request.body.timeUnit)], [400, 501, false]);
    // One of them is a create that Clockify accepts when it names the unit (live-policies.json rows 59 and 0).
    const fields = ({ request: { body } }) => Object.keys(body).filter(key => key !== "timeUnit").sort().join();
    assert.ok(refused.some(row => accepted.some(other => fields(other) === fields(row))));
    const { description } = schemas.CreateTimeOffPolicyRequest.properties.timeUnit;
    assert.ok(description.includes("refuses a create without it") && description.includes(refusal));
});

test("an update keeps the time unit of a policy, whatever it sends", () => {
    // live-policy-writes.json rows 10 to 31: no unit, null, the same unit, the other one, and a value that is no unit.
    const sent = new Set();
    for (const { run } of recordings().runs([...derivationPools, "measured"])) {
        const units = new Map();
        for (const { method, path, status, request, response } of run.rows) {
            if (!/\/time-off\/policies(?:\/\{policyId\})?$/.test(path ?? "") || status >= 300 || !response?.timeUnit) continue;
            if (method === "POST") units.set(response.id, response.timeUnit);
            else if (units.has(response.id)) {
                const unit = units.get(response.id);
                assert.equal(response.timeUnit, unit);
                if (method === "PUT") sent.add(unit + " " + request.body.timeUnit);
            }
        }
    }
    for (const unit of ["DAYS", "HOURS"]) for (const value of [undefined, null, "DAYS", "HOURS", "ZZ"]) assert.ok(sent.has(unit + " " + value), unit + " " + value);
    assert.ok(schemas.CreateTimeOffPolicyRequest.properties.timeUnit.description.endsWith("An update does not change it."));
});

// Fields that a recording shows as null and that the document may still declare as never null, each with its reason. A new one is a wrong
// type: say `nullable: true` in the document, then `node scripts/spec/refinements.mjs --from <document>` moves it into the model. A schema
// that a request shares gets a second schema for the answer, as SharedReportStoredFilter.
const neverNull = new Map([]);

const fieldsOf = lists => Object.entries(lists).flatMap(([schema, names]) => names.split(" ").map(name => schema + "." + name));
// Clockify accepts null there in a change, and the answer then shows another value or nothing of the field: `billable: null` makes a project
// non-billable and `status: null` a custom field INACTIVE. The SDK keeps refusing it. Where the answer shows null, the document declares it.
// A publication answers with an empty body. For `userFilter: null` Clockify published the drafts of both people (live-plan-forms.json rows 77 to
// 79), and no row shows what null does for `viewType` and `notifyUsers` (rows 61 and 62). For an `estimate` of null Clockify stores a budget
// of 0 and keeps the stored time (live-open-estimate-without-amount.json rows 17 and 25), so the SDK refuses it.
const notNoValue = fieldsOf({
    EstimateWithOptionsRequest: "estimate", TimeEstimateRequest: "estimate",
    BulkEditTimeEntryRequest: "billable", ClientUpdate: "archived", PublishAssignmentsRequest: "notifyUsers userFilter viewType", RateRequest: "since", TimeEntryUpdate: "billable customFields tagIds type",
    TaskUpdateRequest: "assigneeIds billable budgetEstimate estimate status userGroupIds", UpdateBalanceAssignmentV1Request: "balanceChange dateRange note",
    SharedReportUpdate: "isPublic", UpdateBalanceRequest: "note value", UpdateCustomFieldRequest: "allowedValues onlyAdminCanEdit required status type",
    UpdateHolidayRequest: "color everyoneIncludingNew occursAnnually userGroups",
    UpdateInvoiceRequest: "clientId discountPercent tax2Percent taxPercent taxType visibleZeroFields", UpdateProjectCustomFieldRequest: "status",
    UpdateProjectMembershipsRequest: "userGroups", UpdateProjectRequest: "archived billable color isPublic name note",
    UpdateRecurringAssignmentRequest: "billable includeNonWorkingDays seriesUpdateOption",
    UpdateTimeOffPolicyRequest: "allowHalfDay allowNegativeBalance archived everyoneIncludingNew hasExpiration toilSyncMethod userGroups",
    patchWorkspacesWorkspaceIdTimeEntriesInvoiced: "invoiced",
});
// Another request with the same schema refuses null (live-empty-texts.json rows 166 and 256).
// In an estimate, null turns a stored one off (row 68), and projectEstimateBody carries it.
const otherwiseRefused = fieldsOf({
    WebhookRequest: "name", CreateTimeOffRequest: "note",
    UpdateProjectEstimateRequest: "budgetEstimate estimateReset timeEstimate",
});
const refusedNulls = new Set([...notNoValue, ...otherwiseRefused]);

/**
 * Each field that is null in a recorded answer, or with `sent` in a request that Clockify accepted, and that `document` declares as never
 * null, with the first operation that shows it.
 */
function hiddenNulls(document, { sent = false } = {}) {
    const { schemas } = document.components, named = pointer => pointer.split("/").pop();
    // A reference can name a property of a schema too, as the type of SharedReportUpdate does.
    const component = pointer => pointer.split("/").slice(2).reduce((node, key) => node[key], document.components);
    const own = schema => schema?.$ref ? own(component(schema.$ref)) : schema;
    const parts = schema => [own(schema), ...["allOf", "oneOf", "anyOf"].flatMap(key => own(schema)?.[key] ?? []).map(own)];
    // A schema without a type takes every value.
    const nullable = schema => parts(schema).some(part => !part || part.nullable) || schema.nullable ||
        !["type", "enum", "properties", "allOf", "oneOf", "anyOf"].some(key => Object.hasOwn(own(schema), key));
    const found = new Map();
    let compared = 0;
    const compare = (value, schema, name, operation) => {
        if (value === null) return nullable(schema) || found.has(name) || found.set(name, operation);
        if (typeof value !== "object") return;
        for (const part of parts(schema)) {
            if (Array.isArray(value)) for (const item of part.items ? value : []) compare(item, part.items, part.items.$ref ? named(part.items.$ref) : name + "[]", operation);
            else for (const [key, child] of Object.entries(part.properties ?? {})) {
                if (value[key] !== undefined) compare(value[key], child, value[key] && child.$ref ? named(child.$ref) : name + "." + key, operation);
            }
        }
    };
    const operations = new Map(Object.values(document.paths).flatMap(Object.values).filter(operation => operation?.operationId)
        .map(operation => [operation.operationId, operation]));
    for (const { operationId, status, request, response } of rows(sent ? tuning : undefined)) {
        const { requestBody, responses = {} } = status < 300 && operations.get(operationId) || {};
        const [value, declared] = sent ? [request?.body, requestBody] : [response, responses[status] ?? responses[200] ?? responses[201]];
        const schema = value && (declared?.$ref ? component(declared.$ref) : declared)?.content?.["application/json"]?.schema;
        if (schema) compared++, compare(value, schema, schema.$ref ? named(schema.$ref) : operationId, operationId);
    }
    return { found, compared };
}

test("a field that a recording shows as null is declared so", () => {
    const { found, compared } = hiddenNulls(doc);
    assert.ok(compared > 10_000, "the check reads the recorded answers: " + compared);
    assert.deepEqual([...found].filter(([field]) => !neverNull.has(field)), []);
    assert.deepEqual([...neverNull.keys()].filter(field => !found.has(field)), [], "a reason without a field");
});

test("a field that an accepted request sends as null is declared so", () => {
    // For example a holiday without automatic entries, created and changed (live-holiday-parts.json rows 2 and 7).
    const { found, compared } = hiddenNulls(doc, { sent: true });
    assert.ok(compared > 10_000, "the check reads the recorded requests: " + compared);
    assert.deepEqual([...found].filter(([field]) => !refusedNulls.has(field)), []);
    assert.deepEqual([...refusedNulls].filter(field => !found.has(field)), [], "a reason without a field");
});

test("a publication takes null only where null publishes for nobody else", () => {
    // Each case has a draft of the person in `userFilter` and one of another person. The deletion of a draft answers whether it was published.
    const { properties } = schemas.PublishAssignmentsRequest, seen = {};
    const all = [...recordings().runs([...derivationPools, "measured"])].find(({ record }) => record.cassette.endsWith("/live-plan-forms.json")).run.rows;
    for (const field of ["search", "userFilter", "userGroupFilter"]) {
        const published = all.filter(row => row.case === field + ".null.delete").map(({ response }) => [response].flat()[0].published);
        assert.equal(published.length, 2, field);
        seen[field] = published[1];
        assert.equal(properties[field].nullable === true, !published[1], field);
    }
    assert.deepEqual(seen, { search: false, userFilter: true, userGroupFilter: false });
    // An empty group and an unknown one (live-plan-lists.json rows 69 to 82), and no filter (live-scheduling-publish.json row 55).
    assert.match(properties.userFilter.description, /Without a filter, and when the filters find nobody .* publishes the drafts of everybody/);
});

test("the SDK refuses a recorded null only where the answer does not show it", () => {
    const names = new Set(notNoValue), bodies = new Map(Object.values(doc.paths).flatMap(Object.values).filter(op => op?.requestBody)
        .map(op => [op.operationId, op.requestBody.content?.["application/json"]?.schema]));
    const shown = [];
    for (const { operationId, method, status, request, response } of rows(tuning)) {
        const [body, answer] = [request?.body, response].map(value => [value].flat()[0]), declared = bodies.get(operationId);
        if (status >= 300 || method === "POST" || !declared || !body) continue;
        const name = (declared.items ?? declared).$ref?.split("/").pop() ?? operationId;
        for (const key of Object.keys(body)) if (body[key] === null && answer?.[key] === null && names.has(name + "." + key)) shown.push(operationId + "." + key);
    }
    assert.deepEqual([...new Set(shown)], []);
});

test("a type that loses its null is found", () => {
    const old = structuredClone(doc), { schemas } = old.components;
    for (const [name, field] of [["TimeEntryDto", "taskName"], ["SharedReportStoredFilter", "weeklyFilter"], ["CreateHolidayRequest", "automaticTimeEntryCreation"], ["ClientUpdate", "address"]]) {
        delete schemas[name].properties[field].nullable;
    }
    assert.deepEqual([...hiddenNulls(old).found.keys()].sort(), ["SharedReportStoredFilter.weeklyFilter", "TimeEntryDto.taskName"]);
    assert.deepEqual([...hiddenNulls(old, { sent: true }).found.keys()].filter(field => !refusedNulls.has(field)).sort(),
        ["ClientUpdate.address", "CreateHolidayRequest.automaticTimeEntryCreation"]);
});
