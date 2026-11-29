// Offline benchmark data. Never use examples from the spec: many contain real-looking IDs.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { parse } from "yaml";

export const spec = parse(await readFile(new URL("../../spec/corrected/clockify.corrected.openapi.yaml", import.meta.url), "utf8"));
const operations = Object.entries(spec.paths).flatMap(([route, methods]) =>
    Object.entries(methods).filter(([, op]) => op.responses).map(([method, op]) => ({
        route, method: method.toUpperCase(), op, segments: route.split("/"),
    })),
// Prefer /expenses/categories over /expenses/{expenseId}, even when both match.
).sort((a, b) => (a.route.match(/\{/g)?.length ?? 0) - (b.route.match(/\{/g)?.length ?? 0));

const canonical = new Map();
for (const route of Object.keys(spec.paths).sort((a, b) => a.length - b.length)) {
    const key = route.match(/\{(\w+)\}$/)?.[1];
    if (key && !canonical.has(key)) canonical.set(key, route);
}
export function seedId(key) {
    const path = canonical.get(key) ?? key;
    return createHash("sha256").update("synthetic:" + path).digest("hex").slice(0, 24);
}
function resolve(ref) {
    return ref.slice(2).split("/").reduce((node, key) => node[key], spec);
}
function preferred(values) {
    return ["PENDING", "ACTIVE", "DAYS"].find((v) => values.includes(v)) ?? values[0];
}
export function synthesize(schema, id, field = "", ancestors = []) {
    if (schema.$ref) {
        if (ancestors.includes(schema.$ref)) return null;
        return synthesize(resolve(schema.$ref), id, field, [...ancestors, schema.$ref]);
    }
    if (schema.allOf) {
        const { allOf, ...own } = schema;
        const values = allOf.map((part) => synthesize(part, id, field, ancestors));
        if (own.type || own.properties || own.enum) values.push(synthesize(own, id, field, ancestors));
        return values.every((v) => v && typeof v === "object" && !Array.isArray(v))
            ? Object.assign({}, ...values) : values[0];
    }
    if (schema.oneOf || schema.anyOf) return synthesize((schema.oneOf ?? schema.anyOf)[0], id, field, ancestors);
    if (schema.enum) return preferred(schema.enum);
    if (schema.type === "array") {
        if (field === "customFieldValues" || ancestors.includes(schema.items?.$ref)) return [];
        return [synthesize(schema.items ?? {}, id, field.replace(/Ids$/, "Id"), ancestors)];
    }
    if (schema.type === "object" || schema.properties) return Object.fromEntries(
        Object.entries(schema.properties ?? {}).map(([k, v]) => [k, synthesize(v, id, k, ancestors)]),
    );
    if (schema.type === "boolean") return false;
    if (["integer", "number"].includes(schema.type)) return Math.max(1, schema.minimum ?? 0);
    if (field === "id" || field === "_id") return id;
    if (field.endsWith("Name") && names[field.replace(/Name$/, "Id")]) return names[field.replace(/Name$/, "Id")];
    if (/Id$/.test(field)) return seedId(field);
    if (/^(active|default)Workspace$/.test(field)) return seedId("workspaceId");
    if (/email/i.test(field) || schema.format === "email") return "member@example.invalid";
    if (/timeZone/i.test(field)) return "UTC";
    if (/currency/i.test(field)) return "USD";
    if (/color/i.test(field)) return "#334455";
    if (/duration|estimate/i.test(field)) return "PT1H";
    if (schema.format === "date-time") return /end/i.test(field) ? "2026-04-02T12:00:00Z" : "2026-04-01T09:00:00Z";
    if (schema.format === "date") return "2026-04-01";
    if (schema.format === "byte") return "YQ==";
    if (schema.format === "uri") return "https://example.invalid/fixture";
    if (field === "statusType") return "PENDING";
    if (field === "status") return "ACTIVE";
    return schema.type === "string" ? "Sandbox " + (field || "value") : {};
}

// Non-CRUD routes and collection envelopes whose entity key is not their last segment.
const entityKeys = {
    user: "userId", users: "userId", workspaces: "workspaceId", categories: "categoryId",
    requests: "requestId", policies: "policyId", "time-entries": "timeEntryId", batch: "timeEntryId",
    "approval-requests": "approvalRequestId", assignments: "assignmentId", "user-groups": "groupId",
    "shared-reports": "sharedReportId", "custom-fields": "customFieldId",
    "in-progress": "timeEntryId", payments: "paymentId", "member-profile": "userId",
};
const names = { userId: "Bob", projectId: "Website", categoryId: "Travel", policyId: "Vacation", tagId: "Review", clientId: "Acme" };
function entityKey(route) {
    for (const segment of route.split("/").reverse()) {
        if (segment.startsWith("{")) return segment.slice(1, -1);
        if (entityKeys[segment]) return entityKeys[segment];
        if (segment.endsWith("s")) return segment.slice(0, -1) + "Id";
    }
    return route;
}
export async function createUpstream(task = {}) {
    const requests = [];
    const payments = new Map();
    let timeOffStatus = "PENDING";
    let categoryName = names.categoryId;
    const server = createServer(async (req, res) => {
        const url = new URL(req.url, "http://127.0.0.1");
        const parts = url.pathname.replace(/^\/api\/v1(?=\/)/, "").split("/");
        const match = operations.find(({ method, segments }) => method === req.method && parts.length === segments.length &&
            segments.every((s, i) => s.startsWith("{") ? !!parts[i] : s === parts[i]));
        const route = match?.route ?? "unmapped";
        const status = match ? Number(Object.keys(match.op.responses).find((s) => /^2\d\d$/.test(s))) : 404;
        const call = req.headers["x-benchmark-call"] ?? null;
        requests.push({ method: req.method, route, status, call });
        res.statusCode = status;
        res.setHeader("last-page", "true");
        if (!match || status === 204) return res.end();
        let response = match.op.responses[status];
        if (response.$ref) response = resolve(response.$ref);
        const media = response.content ?? {};
        if ("application/octet-stream" in media && !("application/json" in media)) {
            res.setHeader("content-type", "application/octet-stream");
            return res.end(Buffer.from("a"));
        }
        res.setHeader("content-type", "application/json");
        const schema = (media["application/json"] ?? Object.values(media)[0])?.schema;
        const key = entityKey(route);
        const param = match.segments.indexOf("{" + key + "}");
        const id = param < 0 ? seedId(key) : /^[0-9a-f]{24}$/.test(parts[param]) ? parts[param] : seedId(url.pathname);
        if (!schema) return res.end();
        const body = synthesize(schema, id);
        const records = Array.isArray(body) ? body : [body, ...Object.values(body ?? {}).filter(Array.isArray).flat()];
        for (const record of records) {
            if (!record || typeof record !== "object") continue;
            if ("name" in record && names[key]) record.name = names[key];
            if ("name" in record && key === "categoryId") record.name = categoryName;
            if (record.approvalRequest) {
                record.approvalRequest.type = "TIMESHEET";
                if (task.expected?.includes("clockify_approvals_resubmit"))
                    record.approvalRequest.status.state = "REJECTED";
            }
            if (task.expected?.includes("clockify_users_set_status") && route === "/user") record.id = seedId("/user/self");
            if (task.expected?.includes("clockify_demo_cleanup")) {
                if ("name" in record) record.name = "DEMO-phase1-" + key.replace(/Id$/, "");
                if ("description" in record) record.description = "DEMO-phase1-entry";
            }
            if ("archived" in record) record.archived = url.searchParams.get("archived") === "true" ||
                task.expected?.includes("clockify_" + ({ projectId: "projects", clientId: "clients" }[key]) + "_delete") === true;
            if (url.searchParams.get("in-progress") === "true" && record.timeInterval) record.timeInterval.end = null;
            if (record.status?.statusType) record.status.statusType = timeOffStatus;
        }
        if (route.endsWith("/payments")) {
            if (req.method === "POST") payments.set(url.pathname, seedId(url.pathname + "/new"));
            if (req.method === "GET" && payments.has(url.pathname)) body[0].id = payments.get(url.pathname);
        }
        const rename = req.method === "PUT" && route.endsWith("/categories/{categoryId}");
        const changeStatus = req.method === "PATCH" && route.endsWith("/requests/{requestId}");
        if (rename || changeStatus) {
            let raw = "";
            for await (const chunk of req) raw += chunk;
            let input;
            try { input = JSON.parse(raw); } catch { /* Missing request body on schema-only probes. */ }
            if (rename && typeof input?.name === "string") body.name = categoryName = input.name;
            if (changeStatus && ["APPROVED", "REJECTED"].includes(input?.status)) {
                timeOffStatus = input.status;
                body.status.statusType = timeOffStatus;
            }
        }
        res.end(JSON.stringify(body));
    });
    await new Promise((ok, fail) => server.once("error", fail).listen(0, "127.0.0.1", ok));
    return { requests, url: "http://127.0.0.1:" + server.address().port + "/api/v1",
        close: () => new Promise((ok) => server.close(ok)) };
}
