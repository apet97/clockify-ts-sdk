// What the finished SDK document says, compared with itself and with the recordings.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { ROOT, parseSpec } from "../official-openapi-report.mjs";
import { derivationPools, recordings } from "../model/recordings.mjs";
import { SDK_SPEC } from "./refinements.mjs";

const doc = parseSpec(readFileSync(ROOT + "/" + SDK_SPEC, "utf8"), SDK_SPEC);
const schemas = doc.components.schemas;
const deref = schema => schema?.$ref ? deref(schemas[schema.$ref.split("/").pop()]) : schema?.allOf?.length === 1 ? deref(schema.allOf[0]) : schema;
const rows = () => [...recordings().runs([...derivationPools, "measured"])].flatMap(({ run }) => run.rows);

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
    for (const name of ["TimeEntry", "TimeEntriesTimeEntry", "TimeEntryDtoImplV1", "TimeEntryWithRatesDtoV1", "TimeEntryInfoDto"]) {
        assert.equal(deref(schemas[name].properties.type), schemas.TimeEntryType, name);
    }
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

test("the time unit of a policy: every accepted create sends it, and a create without it is refused with its values", () => {
    const creates = rows().filter(row => row.method === "POST" && row.request?.body && /\/time-off\/policies$/.test(row.path));
    const accepted = creates.filter(row => row.status === 201);
    assert.ok(accepted.length > 10);
    assert.deepEqual([...new Set(accepted.map(row => row.request.body.timeUnit))].sort(), ["DAYS", "HOURS"]);
    const refusal = "You entered invalid value for field : 'timeUnit'. Value must be from the following set: [DAYS, HOURS]";
    const refused = creates.filter(row => row.response?.message === refusal);
    assert.ok(refused.length > 10);
    for (const { status, response, request } of refused) assert.deepEqual([status, response.code, "timeUnit" in request.body], [400, 501, false]);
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

test("a project, a task and a custom field can be null wherever a recording shows null", () => {
    // Other schemas have such fields too. One that is corrected joins this list.
    const checked = ["Project", "Task", "EstimateDtoV1", "EstimateWithOptionsDto", "TimeEstimateDto", "CustomField", "CustomFieldDtoV1"];
    const named = pointer => pointer.split("/").pop();
    const nullable = schema => schema.nullable === true || (schema.$ref !== undefined && nullable(schemas[named(schema.$ref)])) ||
        (schema.allOf?.length === 1 && nullable(schema.allOf[0]));
    const seen = new Set(), wrong = new Set();
    const compare = (value, schema, owner) => {
        const own = deref(schema), name = schema.$ref ? named(schema.$ref) : owner;
        if (Array.isArray(value)) for (const item of own.items ? value : []) compare(item, own.items, name);
        else if (value && typeof value === "object") for (const [key, child] of Object.entries(own.properties ?? {})) {
            if (value[key] === undefined) continue;
            seen.add(name);
            if (value[key] !== null) compare(value[key], child, name + "." + key);
            else if (!nullable(child)) wrong.add(name + "." + key);
        }
    };
    const replies = new Map(Object.values(doc.paths).flatMap(Object.values).filter(operation => operation?.operationId)
        .map(({ operationId, responses }) => [operationId, responses]));
    for (const { operationId, status, response } of rows()) {
        const reply = status < 300 && response ? replies.get(operationId)?.[status] : undefined;
        const schema = (reply?.$ref ? doc.components.responses[named(reply.$ref)] : reply)?.content?.["application/json"]?.schema;
        if (schema) compare(response, schema, operationId);
    }
    assert.deepEqual(checked.filter(name => !seen.has(name)), [], "the recordings hold each of them");
    assert.deepEqual([...wrong].filter(field => checked.includes(field.split(".")[0])).sort(), []);
});
