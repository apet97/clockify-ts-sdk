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
