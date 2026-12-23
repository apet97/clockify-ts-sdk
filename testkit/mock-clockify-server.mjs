import fs from "node:fs";
import http from "node:http";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { activeMembership, isoDuration, fieldInstant, fixtureFieldValue, personSettings } from "./entry-shapes.mjs";
import {
    defaultReportPageSize, maxReportPage, maxReportPageSize, reportAmounts, reportGroup, reportRounder, reportTotals,
    entriesInListWindow, roundingProfiles, tagTest,
} from "./report-rows.mjs";

const maxLoggedRequests = 10_000;

export function createMockClockifyServer(options = {}, listener) {
    const workspaceId = options.workspaceId ?? process.env.CLOCKIFY_MOCK_WORKSPACE_ID ?? "000000000000000000000001";
    const userId = options.userId ?? process.env.CLOCKIFY_MOCK_USER_ID ?? "000000000000000000000002";
    const roleMode = options.roleProfile
        ? createRoleMode({
              roleProfile: options.roleProfile,
              workspaceId,
              userId,
              exactLastPage: options.exactLastPage === true,
              userTimeZone: options.userTimeZone ?? "UTC",
          })
        : null;
    const requests = [];
    const state = roleMode?.state ?? options.state ?? {
        tags: [
            { id: "000000000000000000000101", name: "Deep Work", archived: false },
            { id: "000000000000000000000102", name: "Review", archived: false },
        ],
        clients: [{ id: "000000000000000000000201", name: "Acme", archived: false }],
        projects: [
            {
                id: "000000000000000000000301",
                name: "Website",
                archived: false,
                clientId: "000000000000000000000201",
            },
        ],
        entries: [],
        invoices: [
            {
                id: "000000000000000000000401",
                number: "INV-1",
                clientId: "000000000000000000000201",
                currency: "USD",
                issuedDate: "2026-06-01T00:00:00Z",
                dueDate: "2026-07-01T00:00:00Z",
                note: "Net 30 terms",
                subject: "Website redesign",
                discount: 500,
                tax: 1000,
                tax2: 0,
                amount: 120000,
                status: "UNSENT",
            },
        ],
        timeOffRequests: [
            {
                id: "000000000000000000000701",
                userId: userId,
                policyId: "000000000000000000000801",
                status: "APPROVED",
            },
        ],
        lastInvoicePut: null,
    };

    const tasks = roleMode?.tasks ?? [];
    const members = new Map();
    const expenses = roleMode?.expenses ?? [];
    const idForFixture = () => randomUUID().replaceAll("-", "").slice(0, 24);

    function json(res, status, body, headers = {}) {
        const payload = JSON.stringify(body);
        res.writeHead(status, {
            "Content-Type": "application/json",
            "Content-Length": Buffer.byteLength(payload),
            "X-Request-Id": randomUUID(),
            ...headers,
        });
        res.end(payload);
    }

    function notFound(res) {
        json(res, 404, { code: "not_found", message: "Mock route not found" });
    }

    function readBody(req) {
        return (req.mockBody ??= new Promise((resolve, reject) => {
            let data = "";
            req.setEncoding("utf8");
            req.on("data", (chunk) => {
                data += chunk;
            });
            req.on("end", () => {
                if (!data) resolve({});
                else {
                    try {
                        resolve(JSON.parse(data));
                    } catch (error) {
                        reject(error);
                    }
                }
            });
            req.on("error", reject);
        }));
    }

    function page(items, url) {
        const pageNumber = Number(url.searchParams.get("page") ?? "1");
        const pageSize = Number(url.searchParams.get("page-size") ?? url.searchParams.get("limit") ?? "50");
        const start = Math.max(0, (pageNumber - 1) * pageSize);
        return items.slice(start, start + pageSize);
    }

    function normalizedParts(url) {
        const raw = url.pathname.split("/").filter(Boolean);
        if (raw[0] === "api" && raw[1] === "v1") return raw.slice(2);
        return raw;
    }

    const server = http.createServer(listener ?? (async (req, res) => {
        try {
            const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
            const parts = normalizedParts(url);
            res.on("finish", () => {
                const entry = { method: req.method, path: "/" + parts.join("/") + url.search, status: res.statusCode };
                if (roleMode) {
                    entry.case = res.mockCase ?? null;
                    if (res.mockDerived) entry.derived = res.mockDerived;
                    if (res.mockBody) entry.body = res.mockBody;
                }
                if (requests.length >= maxLoggedRequests) requests.shift();
                requests.push(entry);
                options.onRequest?.(entry);
            });

            const headerStatus = Number(req.headers["x-mock-status"]);
            const pathStatus = parts[0] === "__error" ? Number(parts[1]) : NaN;
            const forcedStatus = Number(options.failRequest?.({ method: req.method, path: "/" + parts.join("/") }));
            const injected = Number.isFinite(forcedStatus) ? forcedStatus : Number.isFinite(pathStatus) ? pathStatus : headerStatus;
            if (Number.isFinite(injected) && injected >= 400) {
                if (injected === 429) {
                    json(
                        res,
                        429,
                        { code: "rate_limited", message: "Too Many Requests" },
                        {
                            "Retry-After": "30",
                            "X-RateLimit-Reset": String(Math.floor(Date.now() / 1000) + 30),
                        },
                    );
                    return;
                }
                const bodyByStatus = {
                    401: { code: "unauthorized", message: "Unauthorized" },
                    403: { code: "forbidden", message: "Forbidden" },
                    500: { code: "internal_error", message: "Internal Server Error" },
                    503: { code: "service_unavailable", message: "Service Unavailable" },
                };
                json(
                    res,
                    injected,
                    bodyByStatus[injected] ?? { code: "error", message: `HTTP ${injected}` },
                );
                return;
            }

            if (roleMode) {
                const outcome = await roleMode.handle({ req, res, url, parts, json, readBody, page });
                if (outcome === "handled") return;
                if (outcome === "not_found") return notFound(res);
            }

            if (req.method === "GET" && parts.length === 1 && parts[0] === "user") {
                json(res, 200, { id: userId, email: "mock@example.com", name: "Mock User" });
                return;
            }

            if (req.method === "GET" && parts.length === 1 && parts[0] === "workspaces") {
                json(res, 200, [{ id: workspaceId, name: "Mock Workspace" }], { "Last-Page": "true" });
                return;
            }

            if (parts[0] === "workspaces" && parts[1] === workspaceId) {
                const rest = parts.slice(2);
                const resource = rest[0];
                const id = rest[1];

                if (["clients", "projects"].includes(resource) && !id && req.method === "POST") {
                    const record = { ...(await readBody(req)), id: idForFixture(), archived: false };
                    state[resource].push(record);
                    return json(res, 201, record);
                }
                if (
                    resource === "projects" &&
                    id &&
                    rest.length === 2 &&
                    ["GET", "PUT"].includes(req.method)
                ) {
                    const project = state.projects.find((item) => item.id === id);
                    if (!project) return notFound(res);
                    if (req.method === "PUT") {
                        const { isPublic, ...changes } = await readBody(req);
                        Object.assign(project, changes);
                        if (isPublic !== undefined) project.public = isPublic;
                    }
                    return json(res, 200, {billable: true, public: false, ...project});
                }
                if (resource === "projects" && rest[2] === "tasks" && rest.length === 3) {
                    if (req.method === "GET")
                        return json(
                            res,
                            200,
                            tasks.filter((task) => task.projectId === id),
                            { "Last-Page": "true" },
                        );
                    if (req.method === "POST") {
                        const task = { ...(await readBody(req)), projectId: id, id: idForFixture() };
                        tasks.push(task);
                        return json(res, 201, task);
                    }
                }
                if (resource === "time-entries" && !id && req.method === "POST") {
                    const body = await readBody(req);
                    const entry = {
                        ...body,
                        id: idForFixture(),
                        userId,
                        timeInterval: { start: body.start, end: body.end ?? null },
                    };
                    state.entries.push(entry);
                    return json(res, 201, entry);
                }
                if (resource === "time-entries" && id === "batch" && rest.length === 2 && req.method === "POST") {
                    const { timeEntryIds = [] } = await readBody(req);
                    return json(res, 200, state.entries.filter((item) => timeEntryIds.includes(item.id)));
                }
                if (
                    resource === "user" &&
                    id === userId &&
                    rest[2] === "time-entries" &&
                    req.method === "PATCH"
                ) {
                    const entry = state.entries.find((item) => !item.timeInterval?.end);
                    if (!entry) return notFound(res);
                    entry.timeInterval.end = (await readBody(req)).end;
                    return json(res, 200, entry);
                }
                if (resource === "expenses" && !id && req.method === "POST") {
                    const form = await new Response(req, {
                        headers: { "content-type": req.headers["content-type"] },
                    }).formData();
                    const expense = { ...Object.fromEntries(form), id: idForFixture() };
                    expenses.push(expense);
                    return json(res, 201, expense);
                }
                if (resource === "users" && !id && req.method === "GET") {
                    return json(
                        res,
                        200,
                        [{ id: userId, name: "Mock User", email: "mock@example.com" }],
                        { "Last-Page": "true" },
                    );
                }
                if (resource === "user-groups" && rest[2] === "users" && req.method === "POST") {
                    const body = await readBody(req);
                    members.set(id, [...new Set([...(members.get(id) ?? []), body.userId])]);
                    return json(res, 200, { id, userIds: members.get(id) });
                }
                if (resource === "reports" && id === "detailed" && req.method === "POST") {
                    const { page: number = 1, pageSize = defaultReportPageSize } = (await readBody(req)).detailedFilter ?? {};
                    const timeentries = state.entries.slice((number - 1) * pageSize, number * pageSize);
                    return json(res, 200, { totals: [], timeentries });
                }
                if (resource === "reports" && id === "summary" && req.method === "POST") {
                    return json(res, 200, { totals: [], groupOne: [] });
                }
                if (req.method === "GET" && resource === "tags" && !id) {
                    json(res, 200, page(state.tags, url), { "Last-Page": "true" });
                    return;
                }
                if (req.method === "POST" && resource === "tags" && !id) {
                    const body = await readBody(req);
                    const tag = {
                        id: randomUUID().replaceAll("-", "").slice(0, 24),
                        name: body.name ?? body.body?.name ?? "Mock Tag",
                        archived: false,
                    };
                    state.tags.push(tag);
                    json(res, 201, tag);
                    return;
                }
                if (req.method === "DELETE" && resource === "tags" && id) {
                    if (!state.tags.some((tag) => tag.id === id)) {
                        json(res, 404, { code: "not_found", message: `Tag ${id} not found` });
                        return;
                    }
                    state.tags = state.tags.filter((tag) => tag.id !== id);
                    json(res, 200, { id, deleted: true });
                    return;
                }
                if (req.method === "GET" && resource === "clients" && !id) {
                    json(res, 200, page(state.clients, url), { "Last-Page": "true" });
                    return;
                }
                if (req.method === "GET" && resource === "projects" && !id) {
                    json(res, 200, page(state.projects, url), { "Last-Page": "true" });
                    return;
                }
                if (req.method === "GET" && resource === "invoices" && !id) {
                    json(res, 200, { invoices: page(state.invoices, url), total: state.invoices.length }, { "Last-Page": "true" });
                    return;
                }
                if (req.method === "POST" && resource === "invoices" && !id) {
                    const body = await readBody(req);
                    const invoice = {
                        id: randomUUID().replaceAll("-", "").slice(0, 24),
                        number: body.number ?? "INV-NEW",
                        clientId: body.clientId ?? null,
                        currency: body.currency ?? "USD",
                        note: "INPUT BILL INFO HERE",
                        subject: "INPUT BILL INFO HERE",
                        discount: 0,
                        tax: 0,
                        tax2: 0,
                    };
                    state.invoices.push(invoice);
                    json(res, 201, invoice);
                    return;
                }
                if (resource === "webhooks" && req.method === "POST" && !id) {
                    const body = await readBody(req);
                    const webhook = { id: randomUUID().replaceAll("-", "").slice(0, 24), workspaceId, enabled: true, authToken: "mock-webhook-token", ...body };
                    (state.webhooks ??= []).push(webhook);
                    json(res, 201, webhook);
                    return;
                }
                if (resource === "webhooks" && req.method === "GET" && id && rest.length === 2) {
                    const webhook = (state.webhooks ?? []).find((item) => item.id === id);
                    if (!webhook) {
                        notFound(res);
                        return;
                    }
                    json(res, 200, webhook);
                    return;
                }
                if (req.method === "POST" && resource === "invoices" && rest[2] === "items" && rest[3] === "import") {
                    const body = await readBody(req);
                    const invoice = state.invoices.find((inv) => inv.id === id);
                    if (!invoice) {
                        notFound(res);
                        return;
                    }
                    if (!body.from || !body.to) {
                        json(res, 400, { code: 501, message: "from and to are required" });
                        return;
                    }
                    invoice.items = [...(invoice.items ?? []), { description: `Time from ${body.from} to ${body.to}`, quantity: 1, unitPrice: 0, amount: 0 }];
                    json(res, 200, invoice);
                    return;
                }
                if (req.method === "POST" && resource === "invoices" && rest[2] === "items" && rest.length === 3) {
                    const body = await readBody(req);
                    const invoice = state.invoices.find((inv) => inv.id === id);
                    if (!invoice) {
                        notFound(res);
                        return;
                    }
                    const items = invoice.items ?? [];
                    const item = {
                        order: items.length + 1,
                        description: body.description,
                        itemType: body.itemType,
                        applyTaxes: body.applyTaxes ?? "NONE",
                        quantity: body.quantity,
                        unitPrice: body.unitPrice,
                        amount: Math.round((body.quantity * body.unitPrice) / 100),
                    };
                    invoice.items = [...items, item];
                    invoice.subtotal = invoice.items.reduce((sum, line) => sum + (line.amount ?? 0), 0);
                    json(res, 200, invoice);
                    return;
                }
                if (req.method === "PATCH" && resource === "invoices" && rest[2] === "status" && rest.length === 3) {
                    const body = await readBody(req);
                    const invoice = state.invoices.find((inv) => inv.id === id);
                    if (!invoice) {
                        notFound(res);
                        return;
                    }
                    if (body.invoiceStatus === "PAID") {
                        json(res, 400, { message: "Not explicitly possible to change to this status. Add payments to invoice to change its status to paid or partially paid.", code: 501 });
                        return;
                    }
                    invoice.status = body.invoiceStatus;
                    res.writeHead(200);
                    res.end();
                    return;
                }
                if (req.method === "GET" && resource === "invoices" && id) {
                    const invoice = state.invoices.find((inv) => inv.id === id);
                    if (!invoice) {
                        notFound(res);
                        return;
                    }
                    json(res, 200, invoice);
                    return;
                }
                if (req.method === "PUT" && resource === "invoices" && id) {
                    const body = await readBody(req);
                    state.lastInvoicePut = body;
                    const invoice = state.invoices.find((inv) => inv.id === id);
                    const { taxPercent, tax2Percent, discountPercent, ...fields } = body;
                    const percents = Object.fromEntries(
                        [["tax", taxPercent], ["tax2", tax2Percent], ["discount", discountPercent]]
                            .filter(([, value]) => typeof value === "number")
                            .map(([key, value]) => [key, Math.round(value * 100)]),
                    );
                    if (invoice) {
                        Object.assign(invoice, fields, percents);
                        if (taxPercent > 0 && invoice.items) invoice.items = invoice.items.map((item) => ({ ...item, applyTaxes: "TAX1" }));
                    }
                    json(res, 200, invoice ?? { id, ...body });
                    return;
                }
                if (req.method === "POST" && resource === "time-off" && rest[1] === "requests") {
                    json(res, 200, {
                        count: state.timeOffRequests.length,
                        requests: page(state.timeOffRequests, url),
                    });
                    return;
                }
                if (
                    req.method === "GET" &&
                    (resource === "time-entries" || resource === "user") &&
                    (rest.includes("in-progress") || rest.includes("time-entries") || url.searchParams.get("in-progress") === "true")
                ) {
                    json(res, 200, page(url.searchParams.get("in-progress") === "true" ? state.entries.filter(entry => !entry.timeInterval?.end) : state.entries, url), { "Last-Page": "true" });
                    return;
                }
            }

            notFound(res);
        } catch (error) {
            json(res, 500, { code: "mock_error", message: error instanceof Error ? error.message : String(error) });
        }
    }));

    return {
        server,
        state,
        workspaceId,
        userId,
        requests,
        role: roleMode?.info ?? null,
        fixtures: roleMode?.fixtures ?? null,
        tasks: roleMode?.tasks ?? null,
        expenses: roleMode?.expenses ?? null,
        workspace: roleMode?.workspace ?? null,
        async listen(port = 0, host = "127.0.0.1") {
            await new Promise((resolve, reject) => {
                const onError = (error) => reject(error);
                server.once("error", onError);
                server.listen(port, host, () => {
                    server.off("error", onError);
                    resolve();
                });
            });
            const address = server.address();
            if (typeof address !== "object" || address == null) throw new Error("mock server address unavailable");
            return `http://${host}:${address.port}/api/v1`;
        },
        async close() {
            if (!server.listening) return;
            await new Promise((resolve, reject) => {
                server.close((error) => error ? reject(error) : resolve());
            });
        },
    };
}

export const MOCK_ROLES = Object.freeze(["owner", "member", "project_manager", "team_manager"]);
export const MOCK_PROFILES = Object.freeze(["a", "b", "c", "d", "e", "f", "g", "h", "i"]);

export const MOCK_ROLE_FIXTURES = Object.freeze({
    otherUserId: "0000000000000000000000b2",
    user: Object.freeze({ name: "Mock User", email: "mock@example.com" }),
    otherUser: Object.freeze({ name: "Other User", email: "other@example.com" }),
    projects: Object.freeze({
        joined: Object.freeze({ id: "000000000000000000000a01", name: "Joined Project" }),
        hidden: Object.freeze({ id: "000000000000000000000a02", name: "Hidden Project" }),
        public: Object.freeze({ id: "000000000000000000000a03", name: "Public Project" }),
    }),
    tasks: Object.freeze({
        joined: Object.freeze({ id: "000000000000000000000b01", name: "Joined Task" }),
        hidden: Object.freeze({ id: "000000000000000000000b02", name: "Hidden Task" }),
        public: Object.freeze({ id: "000000000000000000000b03", name: "Public Task" }),
    }),
    tag: Object.freeze({ id: "000000000000000000000c01", name: "Mock Tag" }),
    client: Object.freeze({ id: "000000000000000000000d01", name: "Mock Client" }),
    group: Object.freeze({ id: "000000000000000000000e01", name: "Mock Group" }),
    policy: Object.freeze({ id: "000000000000000000000f01", name: "Mock Vacation" }),
    expenseCategory: Object.freeze({ id: "000000000000000000001001", name: "Mock Travel" }),
    customField: Object.freeze({ id: "000000000000000000001101", name: "Mock Field" }),
    entries: Object.freeze({
        own: Object.freeze({ id: "000000000000000000001201", description: "Own finished entry" }),
        other: Object.freeze({ id: "000000000000000000001202", description: "Other finished entry" }),
    }),
    otherApprovalRequestId: "000000000000000000001301",
    otherTimeOffRequestId: "000000000000000000001401",
});

const ROLE_ERRORS = Object.freeze({
    denied: { message: "Access Denied", code: 501 },
    hiddenProject: { message: "You dont have a permission for that project.", code: 501 },
    projectRequired: { message: "Time entry couldn't be created. Project is either required field or given project is archived", code: 501 },
    taskRequired: { message: "Time entry couldn't be created. Task is either required field or given task is completed", code: 501 },
    taskOfOtherProject: { message: "Task doesn't belong to Project", code: 501 },
    tagRequired: { message: "Time entry couldn't be created. Tags are either required or one of the given tags is archived. Please change your input or update your workspace settings.", code: 501 },
    descriptionRequired: { message: "Time entry couldn't be created. Description is required field. Please change your input or update your workspace settings.", code: 501 },
    sharing: { message: "You don't have a permission for that action", code: 403 },
    ratesOff: { message: "Action not allowed. Enable rates in your workspace settings.", code: 501 },
    typeMissing: { message: "type is null but nullable is false", code: 501 },
    noPermission: { message: "You don't have permission to perform this action.", code: 403 },
    unknownUser: { message: "User doesn't belong to Workspace", code: 501 },
    approvedEntry: { message: "Can't edit approved time entry.", code: 4005 },
    lockedEntry: { message: "Can't edit locked time entry.", code: 1003 },
});

export function mockWorkspaceSettings(profile) {
    const settings = {
        timeRoundingInReports: false,
        onlyAdminsSeeBillableRates: true,
        onlyAdminsCreateProject: false,
        onlyAdminsSeeDashboard: false,
        defaultBillableProjects: false,
        lockTimeEntries: null,
        round: { round: "Round to nearest", minutes: "15" },
        projectFavorites: true,
        canSeeTimeSheet: false,
        canSeeTracker: true,
        projectPickerSpecialFilter: false,
        forceProjects: true,
        forceTasks: false,
        forceTags: false,
        forceDescription: false,
        onlyAdminsSeeAllTimeEntries: false,
        onlyAdminsSeePublicProjectsEntries: false,
        trackTimeDownToSecond: true,
        projectGroupingLabel: "client",
        adminOnlyPages: [],
        automaticLock: null,
        onlyAdminsCreateTag: false,
        onlyAdminsCreateTask: false,
        timeTrackingMode: "DEFAULT",
        canManagerEditUsersTime: false,
        schedulingSettings: { enabled: true, everyoneCanSeeAllAssignments: false },
        isProjectPublicByDefault: false,
        onlyAdminsSeeProjectStatus: false,
        entityCreationPermissions: {
            whoCanCreateProjectsAndClients: "EVERYONE",
            whoCanCreateTags: "EVERYONE",
            whoCanCreateTasks: "EVERYONE",
        },
        weekStart: "MONDAY",
        approvalSettings: { approvalEnabled: true, approvalPeriod: "WEEKLY", approvalRoles: ["TEAM_MANAGER", "ADMIN"] },
        expenseApprovalSettings: { approvalRoles: ["TEAM_MANAGER", "ADMIN"] },
    };
    if (profile === "b") {
        settings.forceTasks = true;
        settings.adminOnlyPages = ["PROJECT"];
    } else if (profile === "c") {
        settings.onlyAdminsCreateProject = true;
        settings.onlyAdminsCreateTag = true;
        settings.onlyAdminsCreateTask = true;
        settings.entityCreationPermissions = {
            whoCanCreateProjectsAndClients: "ADMINS",
            whoCanCreateTags: "ADMINS",
            whoCanCreateTasks: "ADMINS",
        };
    } else if (profile === "d") {
        settings.onlyAdminsSeeAllTimeEntries = true;
        settings.onlyAdminsSeePublicProjectsEntries = true;
        settings.onlyAdminsSeeDashboard = true;
    } else if (profile === "e") {
        settings.adminOnlyPages = ["TEAM", "REPORTS"];
        settings.onlyAdminsSeeProjectStatus = true;
        settings.onlyAdminsSeeDashboard = true;
    } else if (profile === "f") {
        settings.forceTags = true;
        settings.forceDescription = true;
    } else if (profile === "g") {
        settings.canManagerEditUsersTime = true;
        settings.schedulingSettings = { enabled: true, everyoneCanSeeAllAssignments: true };
    }
    return settings;
}

const fieldTimestamp = (value) => new Date(value).toISOString().replace(".000Z", "Z");
const fieldStopTypes = new Set(["CHECKBOX", "TXT", "NUMBER", "LINK", "DROPDOWN_SINGLE", "DROPDOWN_MULTIPLE"]);

function entryFieldInput(body, field, perUser) {
    if (!body || !fieldInstant(body.start) || typeof body.description !== "string" || !body.description.trim() ||
        Object.keys(body).some((key) => !["start", "end", "description", "projectId", "customFields"].includes(key))) return;
    const timer = body.end === undefined;
    const supplied = body.customFields !== undefined;
    if (timer ? perUser || (!field.required && !fieldStopTypes.has(field.type)) :
        !fieldInstant(body.end) || Date.parse(body.end) <= Date.parse(body.start)) return;
    if (!supplied) return { timer, supplied };
    if (!perUser || !field.required || !Array.isArray(body.customFields) || body.customFields.length !== 1) return;
    const [item] = body.customFields;
    if (item?.customFieldId !== field.id || item.sourceType !== "WORKSPACE" || Object.keys(item).length !== 3) return;
    const { value } = item;
    if (!fixtureFieldValue(field, value)) return;
    return { timer, supplied, value };
}

function fixtureEarnings(rows, total, displayWhole) {
    const pricedSeconds = new Map();
    for (const row of rows) {
        if (!row.currency) {
            if (row.billable !== false) return {};
            continue;
        }
        const units = (pricedSeconds.get(row.currency) ?? 0) + row.rate * row.timeInterval.duration;
        if (!Number.isSafeInteger(units)) return {};
        pricedSeconds.set(row.currency, units);
    }
    if (!pricedSeconds.size) return {};
    const amountByCurrency = Array.from(pricedSeconds, ([currency, units]) => ({ currency, amount: units / 3600 }));
    const one = amountByCurrency.length === 1 ? amountByCurrency[0] : undefined;
    const displayed = displayWhole
        ? amountByCurrency.map(({ currency, amount }) => ({ currency, amount: Math.round(amount) }))
        : amountByCurrency;
    // The total adds the currencies without a conversion (reports-shape-20261213035458398.json rows 18 to 24 and 26). No recording has a group with two.
    const totalAmount = amountByCurrency.reduce((sum, { amount }) => sum + amount, 0);
    const value = total ? totalAmount : one && displayed[0].amount;
    const amounts = [{ type: "EARNED", ...(value !== undefined && { value }), amountByCurrency: displayed }];
    return total
        ? { amounts, totalAmountByCurrency: amountByCurrency, totalAmount }
        : { amounts, currency: one?.currency, amount: one?.amount };
}

/** The ID and the name of a report row in each group that the mock has. */
const summaryKeys = {
    USER: (item) => [item.userId, item.userName],
    PROJECT: (item) => [item.projectId ?? "", item.projectName],
    CLIENT: (item) => [item.clientId, item.clientName],
    TASK: (item) => [item.taskId ?? "", item.taskName],
    DATE: ({ timeInterval: { start } }) => [start.slice(0, 10), start.slice(0, 10)],
};

function fixtureMeasure(body, kind, workspace, userId, state, reportRow) {
    const { amountShown, dateRangeStart, dateRangeEnd, rounding } = body;
    const projectId = body.projects?.ids?.[0];
    const from = Date.parse(dateRangeStart), through = Date.parse(dateRangeEnd);
    if (typeof projectId !== "string" || !projectId || typeof dateRangeStart !== "string" || typeof dateRangeEnd !== "string" ||
        typeof rounding !== "boolean" || !(from < through) || workspace.currencies.length !== 1 || workspace.currencies[0].code !== "USD") return;
    if (kind === "weekly" && (from % 86400000 || through - from !== 7 * 86400000 - 1)) return;
    const { page, pageSize } = body.detailedFilter ?? {};
    if (kind === "detailed" && (!Number.isInteger(page) || page < 1 || page > maxReportPage ||
        !Number.isInteger(pageSize) || pageSize < 1 || pageSize > maxReportPageSize)) return;
    const filters = {
        summary: { groups: ["PROJECT"] }, detailed: { page, pageSize }, weekly: { group: "USER", subgroup: "TIME" },
    };
    if (!isDeepStrictEqual(body, {
        amountShown, dateRangeStart, dateRangeEnd, timeZone: "UTC", rounding, [kind + "Filter"]: filters[kind],
        users: { ids: [userId], contains: "CONTAINS" }, projects: { ids: [projectId], contains: "CONTAINS" },
    })) return;
    const project = state.projects.find((row) => row.id === projectId);
    if (project?.public !== true || project.archived !== false || project.workspaceId !== workspace.id) return;
    const entries = state.entries.filter((row) => row.userId === userId && row.projectId === projectId &&
        Date.parse(row.timeInterval.start) >= from && Date.parse(row.timeInterval.start) < through);
    const usd = (rate, amount) => rate?.currency === "USD" && rate.amount === amount;
    if (entries.length !== 2 || entries[0].id === entries[1].id || entries[0].billable === entries[1].billable ||
        entries.some((row) => row.workspaceId !== workspace.id || row.type !== "REGULAR" || row.isLocked !== false ||
            row.taskId || row.tagIds?.length || row.approvalRequestId || typeof row.billable !== "boolean" ||
            typeof row.timeInterval.end !== "string" ||
            !usd(row.hourlyRate, row.billable ? 7200 : 0) || !usd(row.costRate, 4800))) return;
    const seconds = (row) => (Date.parse(row.timeInterval.end) - Date.parse(row.timeInterval.start)) / 1000;
    const full = !rounding && entries.every((row) => seconds(row) === 3600);
    const short = state.reportRounding === "nearest-15" && entries.every((row) => seconds(row) === (row.billable ? 1349 : 1801));
    if (!full && !short) return;
    const dayOf = (row) => new Date(row.timeInterval.start).toISOString().slice(0, 10);
    if (dayOf(entries[0]) === dayOf(entries[1])) return;

    const earned = amountShown === "EARNED";
    const round = rounding ? reportRounder(roundingProfiles.get(state.reportRounding)) : undefined;
    const priced = entries.sort((a, b) => Date.parse(b.timeInterval.start) - Date.parse(a.timeInterval.start)).map((entry) => {
        const row = reportRow(entry, false, round);
        row.currency = "USD";
        row.tagIds = entry.tagIds ?? null;
        row.timeInterval.timeZone = entry.timeInterval.timeZone;
        const seconds = row.timeInterval.duration;
        const { value, fields } = reportAmounts(seconds, entry.billable, entry.hourlyRate.amount, entry.costRate.amount, amountShown);
        Object.assign(row, kind === "weekly" ? { amount: Math.round(value) } : fields);
        return { row, value, seconds, billable: entry.billable };
    });
    const rows = priced.map((item) => item.row);
    const totals = [{ _id: "", ...reportTotals(priced, amountShown) }];
    if (kind === "detailed") return { totals, timeentries: rows.slice((page - 1) * pageSize, page * pageSize) };
    const group = reportGroup(priced, amountShown);
    const projectGroup = { ...group, _id: projectId, name: project.name };
    if (kind === "summary") return { totals, groupOne: [{ ...projectGroup, currency: "USD" }] };
    const aggregate = priced.reduce((sum, item) => sum + item.value, 0);

    const days = (user) => Array.from({ length: 7 }, (_, index) => {
        const date = new Date(from + index * 86400000).toISOString().slice(0, 10);
        const row = rows.find((item) => dayOf(item) === date && (!user || !earned || item.billable));
        return row ? { date, duration: row.timeInterval.duration, amount: row.amount, amountByCurrency: [{ currency: "USD", amount: row.amount }] }
            : { date, duration: 0, amount: 0 };
    });
    return { totals, groupOne: [{
        ...group, _id: userId, name: rows[0].userName, amount: aggregate, days: days(true),
        children: [{ ...projectGroup, amount: aggregate, days: days(false) }],
    }] };
}

function createRoleMode({ roleProfile, workspaceId, userId, exactLastPage = false, userTimeZone = "UTC" }) {
    const role = roleProfile.role;
    const profile = roleProfile.profile ?? "a";
    if (!MOCK_ROLES.includes(role)) throw new Error("mock role must be one of " + MOCK_ROLES.join(", "));
    if (!MOCK_PROFILES.includes(profile)) throw new Error("mock profile must be one of " + MOCK_PROFILES.join(", "));
    const matrix = typeof roleProfile.matrix === "string" ? JSON.parse(fs.readFileSync(roleProfile.matrix, "utf8")) : roleProfile.matrix;
    if (!matrix || !Array.isArray(matrix.rows)) throw new Error("mock role mode needs the role access matrix (object or path)");
    const cases = new Map();
    for (const row of matrix.rows) {
        if (row.role !== role || typeof row.status !== "number") continue;
        if (row.profile === profile || (row.profile === "a" && !cases.has(row.case))) cases.set(row.case, row);
    }
    const FX = MOCK_ROLE_FIXTURES;
    const owner = role === "owner";
    const now = roleProfile.now ? new Date(roleProfile.now) : new Date();
    const dayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    const at = (offsetDays, hour) => new Date(dayStart + offsetDays * 86400000 + hour * 3600000).toISOString().replace(/\.\d{3}Z$/, "Z");
    let counter = 0;
    const nextId = () => (++counter).toString(16).padStart(24, "f".repeat(8) + "0".repeat(16)).slice(-24);
    const lockSnapshot = roleProfile.lockSnapshot;
    const fieldControl = roleProfile.entryField;
    const fieldTimers = new WeakMap();
    const recordedSettings = lockSnapshot ?? roleProfile.scenarioSettings;
    const settings = recordedSettings ? structuredClone(recordedSettings) : mockWorkspaceSettings(profile);
    const workspace = {
        id: workspaceId,
        name: "Mock Workspace",
        hourlyRate: { amount: 0, currency: "USD" },
        costRate: { amount: 0, currency: "USD" },
        memberships: [],
        workspaceSettings: settings,
        imageUrl: "",
        featureSubscriptionType: matrix.plan ?? "TRIAL",
        // Every paid plan lists PRIVATE_PROJECT_ACCESS (reads-sweep-nulls.json); Free has public projects only.
        features: ["TIME_TRACKING", "APPROVAL", "TIME_OFF", "EXPENSES", "SCHEDULING", "CUSTOM_FIELDS", "INVOICING",
            ...((matrix.plan ?? "TRIAL") === "FREE" ? [] : ["PRIVATE_PROJECT_ACCESS"])],
        currencies: [{ id: "000000000000000000001501", code: "USD", isDefault: true }],
        subdomain: { name: null, enabled: false },
        cakeOrganizationId: null,
    };
    const ownRoles = owner
        ? [{ role: "WORKSPACE_OWN" }, { role: "WORKSPACE_ADMIN" }]
        : role === "project_manager"
          ? [{ role: "PROJECT_MANAGER", entities: [{ id: FX.projects.joined.id, name: FX.projects.joined.name }] }]
          : role === "team_manager"
            ? [{ role: "TEAM_MANAGER", entities: [{ id: FX.otherUserId, name: FX.otherUser.name }] }]
            : [];
    const users = [
        { id: userId, ...FX.user },
        { id: FX.otherUserId, ...FX.otherUser },
    ].map((user, index) => ({
        ...user,
        activeWorkspace: workspaceId,
        defaultWorkspace: workspaceId,
        status: "ACTIVE",
        profilePicture: "",
        memberships: [activeMembership(workspaceId, user.id, "WORKSPACE")],
        customFields: [],
        settings: personSettings(index === 0 ? userTimeZone : "UTC"),
        roles: index === 0 ? ownRoles : [],
    }));
    const membership = (projectId, id) => activeMembership(projectId, id, "PROJECT");
    const project = (kind, members, extra = {}) => ({
        id: FX.projects[kind].id,
        name: FX.projects[kind].name,
        workspaceId,
        clientId: "",
        clientName: "",
        color: "#03A9F4",
        billable: false,
        public: kind === "public",
        archived: false,
        note: "",
        duration: "PT0S",
        hourlyRate: null,
        costRate: null,
        estimate: { estimate: "PT0S", type: "AUTO" },
        timeEstimate: { estimate: "PT0S", type: "AUTO", resetOption: null, active: false, includeNonBillable: true },
        budgetEstimate: null,
        estimateReset: null,
        template: false,
        memberships: members.map((id) => membership(FX.projects[kind].id, id)),
        ...extra,
    });
    const kinds = new Map([
        [FX.projects.joined.id, "joined"],
        [FX.projects.hidden.id, "hidden"],
        [FX.projects.public.id, "public"],
    ]);
    const task = (kind) => ({
        id: FX.tasks[kind].id,
        name: FX.tasks[kind].name,
        projectId: FX.projects[kind].id,
        assigneeIds: [],
        assigneeId: null,
        userGroupIds: [],
        estimate: "PT0S",
        status: "ACTIVE",
        budgetEstimate: 0,
        billable: false,
        hourlyRate: null,
        costRate: null,
        duration: "PT0S",
    });
    const entry = (id, description, ownerId, start, end, projectId, taskId) => ({
        id,
        description,
        userId: ownerId,
        workspaceId,
        projectId,
        taskId,
        tagIds: [],
        billable: false,
        type: "REGULAR",
        isLocked: false,
        customFieldValues: [],
        kioskId: null,
        // Clockify gives every entry both rates. Neither a project nor a person of this world has one, so the workspace's 0 counts.
        hourlyRate: { ...workspace.hourlyRate },
        costRate: { ...workspace.costRate },
        timeInterval: { start, end, duration: end ? isoDuration(start, end) : null },
    });
    const tasks = [task("joined"), task("hidden"), task("public")];
    const expenses = [];
    const state = {
        tags: [{ id: FX.tag.id, name: FX.tag.name, workspaceId, archived: false }],
        clients: [{ id: FX.client.id, name: FX.client.name, workspaceId, archived: false, address: "", note: "", email: null, currencyId: "000000000000000000001501", ccEmails: [] }],
        projects: [
            project("joined", [userId, FX.otherUserId], { clientId: FX.client.id, clientName: FX.client.name }),
            project("hidden", owner ? [userId, FX.otherUserId] : [FX.otherUserId]),
            project("public", owner ? [userId] : []),
        ],
        entries: [
            entry(FX.entries.own.id, FX.entries.own.description, userId, at(-1, 9), at(-1, 10), FX.projects.joined.id, FX.tasks.joined.id),
            entry(FX.entries.other.id, FX.entries.other.description, FX.otherUserId, at(-1, 11), at(-1, 12), FX.projects.joined.id, FX.tasks.joined.id),
        ],
        invoices: [],
        timeOffRequests: [],
        lastInvoicePut: null,
        users,
        groups: [{ id: FX.group.id, name: FX.group.name, workspaceId, userIds: [userId, FX.otherUserId] }],
        policies: [
            {
                id: FX.policy.id,
                name: FX.policy.name,
                workspaceId,
                archived: false,
                timeUnit: "DAYS",
                allowHalfDay: false,
                allowNegativeBalance: true,
                negativeBalance: null,
                hasExpiration: false,
                everyoneIncludingNew: true,
                approve: { requiresApproval: true, teamManagers: true, specificMembers: false, userIds: [] },
                userIds: [],
                userGroupIds: [],
                color: "#8BC34A",
                icon: null,
                automaticAccrual: null,
                projectId: null,
                automaticTimeEntryCreation: null,
            },
        ],
        expenseCategories: [{ id: FX.expenseCategory.id, name: FX.expenseCategory.name, workspaceId, archived: false, hasUnitPrice: false, priceInCents: 0, unit: "" }],
        customFields: [
            { id: FX.customField.id, name: FX.customField.name, workspaceId, type: "TXT", status: "VISIBLE", required: false, allowedValues: [], entityType: "TIMEENTRY", onlyAdminCanEdit: false, placeholder: "", description: "", projectDefaultValues: [] },
        ],
        approvals: [],
        assignments: [],
        holidays: [],
        webhooks: [],
        sharedReports: [],
    };
    const userName = (id) => state.users.find((user) => user.id === id)?.name ?? "";
    const weekStartOf = (iso) => {
        const day = new Date(iso.slice(0, 10) + "T00:00:00Z");
        day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
        return day;
    };
    const approval = (id, ownerId, periodStart, stateName) => {
        const start = weekStartOf(periodStart);
        const end = new Date(start.getTime() + 7 * 86400000 - 1000);
        return {
            id,
            workspaceId,
            dateRange: { start: start.toISOString().replace(/\.\d{3}Z$/, "Z"), end: end.toISOString().replace(/\.\d{3}Z$/, "Z") },
            owner: { userId: ownerId, userName: userName(ownerId), timeZone: "UTC", startOfWeek: "MONDAY" },
            status: { state: stateName, updatedBy: ownerId, updatedByUserName: userName(ownerId), updatedAt: at(0, 0), note: "" },
            creator: { userId: ownerId, userName: userName(ownerId), userEmail: state.users.find((user) => user.id === ownerId)?.email ?? "" },
        };
    };
    const timeOff = (id, ownerId, start, days, note) => ({
        id,
        workspaceId,
        policyId: FX.policy.id,
        policyName: FX.policy.name,
        userId: ownerId,
        userName: userName(ownerId),
        requesterUserId: ownerId,
        requesterUserName: userName(ownerId),
        note: note ?? "",
        createdAt: at(0, 0),
        timeUnit: "DAYS",
        balance: 20,
        balanceDiff: days,
        status: { statusType: "PENDING", changedByUserId: null, changedByUserName: null, changedForUserName: null, changedAt: null, note: null },
        timeOffPeriod: { period: { start: start + "T00:00:00Z", end: new Date(Date.parse(start + "T00:00:00Z") + days * 86400000 - 1000).toISOString().replace(/\.\d{3}Z$/, "Z") }, halfDay: false, halfDayPeriod: "NOT_DEFINED", halfDayHours: null },
    });
    state.approvals.push(approval(FX.otherApprovalRequestId, FX.otherUserId, at(-7, 0), "PENDING"));
    state.timeOffRequests.push(timeOff(FX.otherTimeOffRequestId, FX.otherUserId, at(14, 0).slice(0, 10), 1, "Other user's request"));

    const deniedHidden = () => (cases.get("project.get_hidden")?.status ?? 200) >= 400;
    const kindOf = (projectId) => kinds.get(projectId) ?? (state.projects.some((item) => item.id === projectId) ? "created" : null);
    const visible = (item) => owner || kindOf(item.id) !== "hidden";
    const mine = (item) => owner || kindOf(item.id) === "joined" || kindOf(item.id) === "created";
    const tasksOf = (projectId) => tasks.filter((item) => item.projectId === projectId);
    const named = (items, url, key = "name") => {
        const wanted = url.searchParams.get("name");
        if (!wanted) return items;
        const strict = url.searchParams.get("strict-name-search") === "true";
        const needle = wanted.toLowerCase();
        return items.filter((item) => {
            const value = String(item[key] ?? "").toLowerCase();
            return strict ? value === needle : value.includes(needle);
        });
    };
    const hydrate = (item) => {
        const projectRow = state.projects.find((row) => row.id === item.projectId);
        const taskRow = tasks.find((row) => row.id === item.taskId);
        return {
            ...item,
            project: projectRow ? { id: projectRow.id, name: projectRow.name, color: projectRow.color, clientId: projectRow.clientId, clientName: projectRow.clientName, billable: projectRow.billable, public: projectRow.public, archived: projectRow.archived, workspaceId } : null,
            task: taskRow ? { id: taskRow.id, name: taskRow.name, projectId: taskRow.projectId, status: taskRow.status, billable: taskRow.billable, estimate: taskRow.estimate, assigneeIds: [] } : null,
            tags: state.tags.filter((tag) => (item.tagIds ?? []).includes(tag.id)),
            user: state.users.filter((user) => user.id === item.userId).map((user) => ({ id: user.id, name: user.name, email: user.email, status: user.status }))[0] ?? null,
        };
    };
    const reportRow = (item, earned, round) => {
        const projectRow = state.projects.find((row) => row.id === item.projectId);
        const taskRow = tasks.find((row) => row.id === item.taskId);
        const start = Date.parse(item.timeInterval.start);
        const elapsed = Math.round((Date.parse(item.timeInterval.end) - start) / 1000);
        const adjust = round && Number.isSafeInteger(elapsed) && elapsed >= 0;
        const duration = adjust ? round(elapsed) : elapsed;
        const reportedEnd = adjust ? new Date(start + duration * 1000).toISOString().replace(".000Z", "Z") : item.timeInterval.end;
        const currency = item.hourlyRate?.currency;
        const rate = item.billable ? item.hourlyRate?.amount : 0;
        return {
            _id: item.id,
            id: item.id,
            description: item.description,
            userId: item.userId,
            userName: userName(item.userId),
            userEmail: state.users.find((user) => user.id === item.userId)?.email ?? "",
            projectId: item.projectId,
            projectName: projectRow?.name ?? "",
            projectColor: projectRow?.color ?? "",
            clientId: projectRow?.clientId ?? "",
            clientName: projectRow?.clientName ?? "",
            taskId: item.taskId,
            taskName: taskRow?.name ?? "",
            tags: state.tags.filter((tag) => (item.tagIds ?? []).includes(tag.id)).map((tag) => ({ _id: tag.id, name: tag.name })),
            billable: item.billable,
            isLocked: false,
            approvalRequestId: null,
            type: "REGULAR",
            timeInterval: { start: item.timeInterval.start, end: reportedEnd, duration },
            ...(earned && typeof item.billable === "boolean" && /^[A-Z]{3}$/.test(currency)
                && Number.isSafeInteger(rate) && Number.isSafeInteger(rate * duration)
                && { currency, rate, amount: state.reportRounding ? Math.round(rate * duration / 3600) : rate * duration / 3600 }),
        };
    };

    // Recorded user reads carry an empty membership list unless the request asks for memberships (reads-role-owner-nulls.json).
    const shownUser = (user, memberships) => ({ ...user, memberships: memberships || [] });
    const defaultCurrency = () => (workspace.currencies.find((currency) => currency.isDefault) ?? workspace.currencies[0]).code;
    async function handle({ req, res, url, parts, json, readBody, page }) {
        const method = req.method;
        const unmeasured = () => (owner ? "unmeasured" : "not_found");
        const answer = async (caseId, produce, context = {}) => {
            const row = cases.get(caseId);
            if (!row) return unmeasured();
            res.mockCase = caseId;
            if (context.derived) res.mockDerived = context.derived;
            if (row.status >= 400) {
                let body = { message: "Bad Request", code: row.code ?? row.status };
                if (row.status === 403) body = ROLE_ERRORS.denied;
                else if (caseId === "entry.create_on_hidden_project") body = ROLE_ERRORS.hiddenProject;
                else if (caseId === "entry.create_past_without_project") body = ROLE_ERRORS.projectRequired;
                else if (caseId === "entry.create_past_without_task" || caseId === "timer.stop_without_task") body = ROLE_ERRORS.taskRequired;
                else if (caseId === "entry.create_past_without_tag") body = ROLE_ERRORS.tagRequired;
                else if (caseId === "entry.create_past_without_description") body = ROLE_ERRORS.descriptionRequired;
                else if (caseId === "task.create_duplicate_name") body = { message: "Task with name '" + (context.name ?? "") + "' already exists", code: 501 };
                json(res, row.status, context.errorBody ?? body);
                return "handled";
            }
            const produced = await produce(row);
            if (row.status === 204) {
                res.writeHead(204, { "X-Request-Id": randomUUID() });
                res.end();
            } else {
                json(res, row.status, produced?.body ?? produced ?? {}, produced?.headers ?? {});
            }
            return "handled";
        };
        const measured = (caseId) => cases.get(caseId)?.status != null;
        const refuse = (status, body, caseId, derived) => {
            res.mockCase = caseId;
            if (derived) res.mockDerived = derived;
            json(res, status, body);
            return "handled";
        };
        const onProject = (base, projectId, { readLike = false } = {}) => {
            const kind = kindOf(projectId);
            if (kind === null) return { caseId: null };
            if (cases.has(base + "_" + kind)) return { caseId: base + "_" + kind };
            if (kind === "hidden" && deniedHidden()) return { caseId: "project.get_hidden", derived: "hidden_project" };
            if (owner && cases.has(base + "_joined")) return { caseId: base + "_joined", derived: "owner_any_target" };
            if (kind === "created" && readLike && cases.has(base + "_joined")) return { caseId: base + "_joined", derived: "created_project" };
            if (kind === "public" && readLike && cases.has(base + "_joined")) return { caseId: base + "_joined", derived: "public_as_joined" };
            return { caseId: null };
        };
        const list = (items) => {
            const size = Number(url.searchParams.get("page-size") ?? url.searchParams.get("limit") ?? "50");
            const last = !exactLastPage || Number(url.searchParams.get("page") ?? "1") * size >= items.length;
            return { body: page(items, url), headers: { "Last-Page": String(last) } };
        };

        if (method === "GET" && parts.length === 1 && parts[0] === "user") {
            return answer("user.current", () => shownUser(state.users[0], url.searchParams.get("include-memberships") === "true" && state.users[0].memberships));
        }
        if (method === "GET" && parts.length === 1 && parts[0] === "workspaces") {
            return answer("workspaces.list", () => ({ body: [workspace], headers: { "Last-Page": "true" } }));
        }
        if (method === "GET" && parts.length === 2 && parts[0] === "shared-reports" && state.sharedReports.some((item) => item.id === parts[1])) {
            return answer("shared_report.view_own", () => ({ totals: [], donutChart: [], groupTotals: {}, groupOne: [], filters: state.sharedReports.find((item) => item.id === parts[1]) }));
        }
        if (parts[0] !== "workspaces" || parts[1] !== workspaceId) return "unmeasured";
        const rest = parts.slice(2);
        const [resource, id, sub, subId] = rest;
        if (rest.length === 0) return method === "GET" ? answer("workspace.get", () => workspace) : unmeasured();

        if (state.scenarios && method === "GET" && id) {
            if (resource === "projects" && !state.projects.some((row) => row.id === id)) return "not_found";
            if (resource === "time-entries" && rest.length === 2 && !state.entries.some((row) => row.id === id)) return "not_found";
        }

        const measureFixture = state.reportRounding !== undefined && !state.scenarios?.includes("multiple-currencies");
        if (method === "POST" && resource === "reports" && rest.length === 2 && id === "weekly" && !(measureFixture && owner)) {
            return answer("report.weekly_own", () => ({ totals: [], groupOne: [] }));
        }
        if (method === "POST" && resource === "reports" && rest.length === 2 && id === "attendance") return answer("report.attendance", () => ({ totals: [], entities: [] }));
        if (method === "POST" && resource === "reports" && rest.length === 3 && id === "expenses" && sub === "detailed") return answer("report.expenses_detailed", () => ({ totals: [], expenses: [] }));
        if (method === "GET" && resource === "holidays" && rest.length === 2 && id === "in-period") return answer("holidays.in_period_own", () => list(state.holidays));
        if (method === "POST" && rest.join("/") === "scheduling/assignments/user-filter/totals") return answer("scheduling.capacity", () => list([]));
        if (method === "GET" && rest.length === 5 && rest.slice(0, 4).join("/") === "scheduling/assignments/projects/totals") {
            return answer(measured("scheduling.project_totals_switch_on") ? "scheduling.project_totals_switch_on" : "scheduling.project_totals_joined", () => list([]));
        }
        for (const [kind, label, caseId] of [["invoices", "Invoice", "invoice.get_unknown"], ["webhooks", "Webhook", "webhook.get_unknown"]]) {
            if (method !== "GET" || resource !== kind || rest.length !== 2 || id === "settings") continue;
            const known = state[kind].some((item) => item.id === id);
            if (owner) return known ? unmeasured() : answer(caseId, () => ({}), { errorBody: { message: label + " doesn't belong to Workspace", code: 501 } });
            return answer(caseId, () => ({}), known ? { derived: "refused_first" } : {});
        }
        if (method === "GET" && resource === "clients" && rest.length === 2 && state.clients.some((item) => item.id === id)) return answer("client.get", () => state.clients.find((item) => item.id === id));
        if (method === "GET" && resource === "projects" && rest.length === 3 && sub === "custom-fields" && kindOf(id) !== "hidden") {
            const fields = state.scenarios?.includes("required-custom-fields")
                ? state.customFields.filter((item) => item.required || (fieldControl && item.id === FX.customField.id && kindOf(id) === "public")) : [];
            return answer("project.custom_fields_joined", () => list(fields));
        }
        if (method === "GET" && resource === "entities" && rest.length === 2 && id === "updated") return answer("entities.updated", () => list([]));
        if (method === "POST" && resource === "invoices" && rest.length === 2 && id === "info") return answer("invoices.info", () => ({ total: state.invoices.length, invoices: state.invoices }));
        if (method === "GET" && resource === "tags" && rest.length === 2 && state.tags.some((item) => item.id === id)) return answer("tag.get", () => state.tags.find((item) => item.id === id));
        if (method === "GET" && resource === "time-off" && rest.length === 3 && id === "policies" && state.policies.some((item) => item.id === sub)) return answer("time_off.policy_get", () => state.policies.find((item) => item.id === sub));
        if (method === "GET" && resource === "time-off" && rest.length === 4 && id === "balance" && sub === "policy") return answer("time_off.balance_policy", () => ({ count: 0, balances: [] }));
        if (method === "POST" && resource === "users" && rest.length === 2 && id === "info") return answer("users.info", () => list(state.users.map((user) => shownUser(user))));
        if (method === "POST" && resource === "time-entries" && rest.length === 2 && id === "batch") {
            const body = await readBody(req);
            const wanted = body.timeEntryIds ?? [];
            const rows = state.entries.filter((item) => wanted.includes(item.id));
            if (rows.length === 0 || rows.some((item) => item.userId !== userId)) return unmeasured();
            return answer("entries.get_many_own", () => rows);
        }

        const switched = (base) => (measured(base + "_switch_on") ? base + "_switch_on" : base);
        const onRecord = resource === "projects" ? state.projects.find((item) => item.id === id) : undefined;
        if (onRecord && !(kindOf(id) === "hidden" && deniedHidden())) {
            const manages = role === "project_manager" && mine(onRecord);
            const context = role === "project_manager" ? { errorBody: ROLE_ERRORS.ratesOff } : owner || kindOf(id) === "public" ? {} : { derived: "not_managed" };
            if (method === "DELETE" && rest.length === 2) {
                return answer(manages ? "project.delete_managed" : "project.delete_not_managed", () => {
                    state.projects.splice(state.projects.indexOf(onRecord), 1);
                    return onRecord;
                });
            }
            if (manages || role !== "project_manager") {
                const record = sub === "tasks" && rest.length >= 4 ? tasksOf(id).find((item) => item.id === subId) : undefined;
                if (record && method === "DELETE" && rest.length === 4) {
                    return answer("task.delete", () => {
                        tasks.splice(tasks.indexOf(record), 1);
                        return record;
                    }, context);
                }
                if (record && method === "PUT" && rest.length === 5 && (rest[4] === "hourly-rate" || rest[4] === "cost-rate")) {
                    const body = await readBody(req);
                    const billable = rest[4] === "hourly-rate";
                    return answer(switched(billable ? "task.rate_set" : "task.cost_rate_set"), () => Object.assign(record, { [billable ? "hourlyRate" : "costRate"]: { amount: body.amount, currency: defaultCurrency() } }), context);
                }
                if (method === "PUT" && rest.length === 5 && sub === "users" && rest[4] === "cost-rate") {
                    const body = await readBody(req);
                    return answer(switched("project.user_cost_rate_set"), () => {
                        const member = onRecord.memberships.find((item) => item.userId === subId);
                        if (member) member.costRate = { amount: body.amount, currency: defaultCurrency() };
                        return onRecord;
                    }, context);
                }
                if (method === "PATCH" && rest.length === 3 && sub === "template") {
                    const body = await readBody(req);
                    return answer("project.template_set", () => Object.assign(onRecord, { template: body.isTemplate === true }), context);
                }
                if (method === "PATCH" && rest.length === 3 && sub === "memberships") {
                    const body = await readBody(req);
                    return answer("project.memberships_replace", () => {
                        onRecord.memberships = (body.memberships ?? []).map((item) => membership(id, item.userId));
                        return onRecord;
                    }, context);
                }
            } else {
                const record = sub === "tasks" && rest.length >= 4 ? tasksOf(id).find((item) => item.id === subId) : undefined;
                const rate = rest.length === 5 && method === "PUT" && (rest[4] === "hourly-rate" || rest[4] === "cost-rate") ? rest[4] : null;
                let caseId = null;
                let produce = () => onRecord;
                if (record && method === "DELETE" && rest.length === 4) {
                    caseId = "task.delete_not_managed";
                    produce = () => tasks.splice(tasks.indexOf(record), 1)[0];
                } else if (record && method === "PUT" && rest.length === 4) {
                    const body = await readBody(req);
                    caseId = "task.update_not_managed";
                    produce = () => Object.assign(record, body);
                } else if (record && rate) caseId = rate === "hourly-rate" ? "task.rate_set_not_managed" : "task.cost_rate_set_not_managed";
                else if (sub === "users" && rate) caseId = rate === "hourly-rate" ? "project.user_rate_set_not_managed" : "project.user_cost_rate_set_not_managed";
                else if (method === "PATCH" && rest.length === 3 && sub === "template") {
                    const body = await readBody(req);
                    caseId = "project.template_set_not_managed";
                    produce = () => Object.assign(onRecord, { template: body.isTemplate === true });
                } else if (method === "PATCH" && rest.length === 3 && sub === "memberships") caseId = "project.memberships_replace_not_managed";
                else if (method === "PATCH" && rest.length === 3 && sub === "estimate") caseId = "project.estimate_not_managed";
                else if (method === "POST" && rest.length === 3 && sub === "memberships") caseId = "project.add_member_not_managed";
                if (caseId && measured(caseId)) return answer(caseId, produce);
            }
        }
        const ifMeasured = (caseId, produce, context) => (measured(caseId) ? answer(caseId, produce, context) : unmeasured());
        // Below owner, the start of an own entry decides, the stored one and a new one (capabilities-sweep-locks-fixed-20261215210326909.json rows 239 to
        // 254, and the same rows of the two manager roles).
        const sealed = (record, start) => state.scenarios?.includes("locked") && !owner && record?.userId === userId &&
            [record.timeInterval.start, start].some((time) => Date.parse(time) < Date.parse(settings.lockTimeEntries));
        const refuseSealed = (caseId) => refuse(403, ROLE_ERRORS.lockedEntry, caseId, settings.automaticLock ? "automatic_lock" : "fixed_lock");
        if (resource === "user" && rest.length === 3 && sub === "time-entries" && method === "DELETE") {
            const ids = (url.searchParams.get("time-entry-ids") ?? "").split(",");
            if (state.entries.some((item) => ids.includes(item.id) && sealed(item))) return refuseSealed("entries.delete_many_own");
            return ifMeasured(id === userId ? "entries.delete_many_own" : "entries.delete_many_other", () => {
                const gone = state.entries.filter((item) => ids.includes(item.id));
                for (const item of gone) state.entries.splice(state.entries.indexOf(item), 1);
                return gone;
            });
        }
        if ((resource === "hourly-rate" || resource === "cost-rate") && rest.length === 1 && method === "PUT") {
            return ifMeasured(resource === "hourly-rate" ? "workspace.rate_set_same" : "workspace.cost_rate_set_same", () => ({}));
        }
        if (resource === "invoices" && rest.length === 1 && method === "POST" && !owner) return ifMeasured("invoice.create", () => ({}));
        if (resource === "invoices" && rest.length === 3 && sub === "items" && method === "POST" && !owner) return ifMeasured("invoice.item_add", () => ({}));
        if (resource === "projects" && id === "from-template" && rest.length === 2 && method === "POST" && measured("project.create_from_template")) {
            const body = await readBody(req);
            return answer("project.create_from_template", () => {
                const template = state.projects.find((item) => item.id === body.templateProjectId) ?? state.projects[0];
                const record = { ...template, id: nextId(), name: body.name ?? "Mock project from a template", template: false };
                state.projects.push(record);
                return record;
            });
        }

        if (resource === "projects") {
            if (rest.length === 1 && method === "GET") {
                const query = url.searchParams;
                const caseId = query.get("hydrated") === "true" ? "projects.list_hydrated" : query.get("contains-user") === "true" && query.get("users") ? "projects.list_mine" : query.get("access") === "PUBLIC" ? "projects.list_public" : "projects.list";
                return answer(caseId, () => {
                    let rows = state.projects.filter(caseId === "projects.list_mine" ? mine : visible);
                    rows = named(rows, url);
                    const archived = query.get("archived");
                    if (archived !== null) rows = rows.filter((item) => String(item.archived) === archived);
                    const clients = query.getAll("clients").flatMap((value) => value.split(",")).filter(Boolean);
                    if (clients.length) rows = rows.filter((item) => clients.includes(item.clientId));
                    if (caseId === "projects.list_hydrated") rows = rows.map((item) => ({ ...item, tasks: tasksOf(item.id), client: state.clients.find((client) => client.id === item.clientId) ?? null }));
                    return list(rows);
                });
            }
            if (rest.length === 1 && method === "POST") {
                const body = await readBody(req);
                // A second create with a taken name and no client on either is refused (spec/evidence/recordings/repeats-projects.json).
                // The answer under a client was not recorded and is left unmodelled.
                if (!body.clientId && state.projects.some((item) => item.name === body.name && !item.clientId)) {
                    return refuse(400, { message: body.name + " project for client  already exists.", code: 501 }, "project.create", "repeat_name");
                }
                return answer("project.create", () => {
                    const { isPublic, ...fields } = body;
                    const projectId = nextId();
                    const record = { ...project("joined", [userId]), ...fields, id: projectId, public: isPublic === true, memberships: [membership(projectId, userId)] };
                    state.projects.push(record);
                    return record;
                });
            }
            const target = state.projects.find((item) => item.id === id);
            if (rest.length === 2 && method === "GET") {
                const { caseId, derived } = onProject("project.get", id, { readLike: true });
                if (!caseId) return unmeasured();
                return answer(caseId, () => (url.searchParams.get("hydrated") === "true" ? { ...target, tasks: tasksOf(id) } : target), { derived });
            }
            if (rest.length === 5 && sub === "users" && rest[4] === "hourly-rate" && method === "PUT") {
                if (!target) return unmeasured();
                if (kindOf(id) === "hidden" && deniedHidden()) return answer("project.get_hidden", () => target, { derived: "hidden_project" });
                const body = await readBody(req);
                return answer(measured("project.user_rate_set_switch_on") ? "project.user_rate_set_switch_on" : "project.user_rate_set", () => {
                    const member = target.memberships.find((item) => item.userId === subId);
                    if (member) member.hourlyRate = { amount: body.amount, currency: defaultCurrency() };
                    return target;
                }, role === "project_manager" ? { errorBody: ROLE_ERRORS.ratesOff } : {});
            }
            if (rest.length === 2 && method === "PUT") {
                const body = await readBody(req);
                if (!owner && kindOf(id) === "public" && measured("project.update_not_managed")) return answer("project.update_not_managed", () => target);
                const rateCase = switched("project.rate_set");
                if (body.hourlyRate && body.hourlyRate.amount !== target.hourlyRate?.amount && measured(rateCase)) {
                    return answer(rateCase, () => Object.assign(target, { hourlyRate: { amount: body.hourlyRate.amount, currency: defaultCurrency() } }), cases.get(rateCase).code === 403 ? { errorBody: ROLE_ERRORS.noPermission } : {});
                }
                const { caseId, derived } = onProject("project.update", id);
                if (!caseId) return unmeasured();
                return answer(caseId, () => {
                    const { isPublic, ...changes } = body;
                    Object.assign(target, changes);
                    if (isPublic !== undefined) target.public = isPublic;
                    return target;
                }, { derived });
            }
            if (rest.length === 3 && sub === "estimate" && method === "PATCH") {
                const { caseId, derived } = onProject("project.estimate", id);
                if (!caseId) return unmeasured();
                const body = await readBody(req);
                return answer(caseId, () => Object.assign(target, body), { derived });
            }
            if (rest.length === 3 && sub === "memberships" && method === "POST") {
                const { caseId, derived } = onProject("project.add_member", id);
                if (!caseId) return unmeasured();
                const body = await readBody(req);
                return answer(caseId, () => {
                    for (const memberId of body.userIds ?? []) {
                        if (!target.memberships.some((item) => item.userId === memberId)) target.memberships.push(membership(id, memberId));
                    }
                    return target;
                }, { derived });
            }
            if (sub === "tasks" && rest.length === 3 && method === "GET") {
                const { caseId, derived } = onProject("tasks.list", id, { readLike: true });
                if (!caseId) return unmeasured();
                return answer(caseId, () => {
                    let rows = named(tasksOf(id), url);
                    const active = url.searchParams.get("is-active");
                    if (active !== null) rows = rows.filter((item) => (item.status === "ACTIVE") === (active === "true"));
                    return list(rows);
                }, { derived });
            }
            if (sub === "tasks" && rest.length === 3 && method === "POST") {
                const body = await readBody(req);
                const duplicate = tasksOf(id).some((item) => item.name === body.name);
                let { caseId, derived } = onProject("task.create", id, { readLike: kindOf(id) === "created" });
                if (caseId && duplicate && cases.has("task.create_duplicate_name") && (owner || kindOf(id) !== "hidden")) caseId = "task.create_duplicate_name";
                if (!caseId) return unmeasured();
                return answer(caseId, () => {
                    const record = { ...task("joined"), ...body, id: nextId(), projectId: id };
                    tasks.push(record);
                    return record;
                }, { derived, name: body.name });
            }
            if (sub === "tasks" && rest.length === 4 && (method === "GET" || method === "PUT")) {
                const record = tasksOf(id).find((item) => item.id === subId);
                const { caseId, derived } = onProject(method === "GET" ? "task.get" : "task.update", id, { readLike: method === "GET" });
                if (!caseId || !record) return unmeasured();
                const body = method === "PUT" ? await readBody(req) : null;
                return answer(caseId, () => (body ? Object.assign(record, body) : record), { derived });
            }
            return unmeasured();
        }

        if ((resource === "tags" || resource === "clients") && rest.length === 2 && (method === "PUT" || method === "DELETE")) {
            const rows = resource === "tags" ? state.tags : state.clients;
            const record = rows.find((item) => item.id === id);
            if (!record) return unmeasured();
            const base = resource === "tags" ? "tag" : "client";
            if (method === "DELETE") {
                return answer(base + ".delete", () => {
                    rows.splice(rows.indexOf(record), 1);
                    return record;
                });
            }
            const body = await readBody(req);
            return answer(base + ".update", () => Object.assign(record, body));
        }
        if (resource === "tags" && rest.length === 1) {
            if (method === "GET") {
                return answer("tags.list", () => {
                    let rows = named(state.tags, url);
                    const archived = url.searchParams.get("archived");
                    if (archived !== null) rows = rows.filter((item) => String(item.archived) === archived);
                    return list(rows);
                });
            }
            if (method === "POST") {
                const body = await readBody(req);
                // A second create with a taken name is refused (spec/evidence/recordings/repeats-core.json).
                if (state.tags.some((item) => item.name === body.name)) return refuse(400, { message: "Tag with name '" + body.name + "' already exists", code: 501 }, "tag.create", "repeat_name");
                return answer("tag.create", () => {
                    const record = { id: nextId(), name: body.name ?? "Mock Tag", workspaceId, archived: false };
                    state.tags.push(record);
                    return record;
                });
            }
        }
        if (resource === "clients" && rest.length === 1) {
            if (method === "GET") {
                return answer("clients.list", () => {
                    let rows = named(state.clients, url);
                    const archived = url.searchParams.get("archived");
                    if (archived !== null) rows = rows.filter((item) => String(item.archived) === archived);
                    return list(rows);
                });
            }
            if (method === "POST") {
                const body = await readBody(req);
                if (state.clients.some((item) => item.name === body.name)) return refuse(400, { message: "Client with name '" + body.name + "' already exists", code: 501 }, "client.create", "repeat_name");
                return answer("client.create", () => {
                    const record = { ...state.clients[0], ...body, id: nextId(), archived: false };
                    state.clients.push(record);
                    return record;
                });
            }
        }

        const unmeasuredField = () => {
            res.mockDerived = "unmeasured_custom_field";
            return "not_found";
        };
        const currentEntryField = (projectId) => {
            const field = state.customFields.find((item) => item.id === FX.customField.id);
            const project = state.projects.find((item) => item.id === projectId);
            if (!field || url.search || workspace.featureSubscriptionType !== "TRIAL" ||
                Object.entries(fieldControl.settings).some(([key, value]) => !isDeepStrictEqual(workspace.workspaceSettings[key], value)) ||
                field.workspaceId !== workspaceId || field.type !== fieldControl.type || field.entityType !== "TIMEENTRY" ||
                typeof field.required !== "boolean" || field.status !== "VISIBLE" || field.onlyAdminCanEdit ||
                !isDeepStrictEqual(field.allowedValues, fieldControl.allowedValues) ||
                (field.type === "CHECKBOX" ? field.workspaceDefaultValue !== null : field.workspaceDefaultValue != null) ||
                field.projectDefaultValues?.length || state.customFields.some((item) => item !== field && item.entityType === "TIMEENTRY") ||
                (projectId !== undefined && (project?.workspaceId !== workspaceId || project.public !== true || project.archived !== false))) return;
            return field;
        };
        const createEntry = async (ownerId) => {
            const body = await readBody(req);
            if (fieldControl) {
                const field = currentEntryField(body?.projectId);
                const input = field && entryFieldInput(body, field, resource === "user");
                if (!input || ownerId !== userId || (input.timer && state.entries.some((item) => !item.timeInterval.end))) return unmeasuredField();
                if (field.required && !input.timer && !input.supplied) {
                    const kind = field.type === "TXT" ? "text" : field.type.toLowerCase();
                    return refuse(400, { code: 501 }, "entry.omitted_required_" + kind, "required_custom_field");
                }
                const record = entry(nextId(), body.description, ownerId, fieldTimestamp(body.start), input.timer ? null : fieldTimestamp(body.end),
                    body.projectId ?? null, null);
                record.tagIds = null;
                record.customFieldValues = [{ customFieldId: field.id, ...(input.supplied && { value: input.value }) }];
                if (input.timer) fieldTimers.set(record, { entry: structuredClone(record), required: field.required });
                state.entries.push(record);
                res.mockCase = input.timer ? (field.required ? "timer.omitted_required_field" : "timer.omitted_optional_field") :
                    input.supplied ? "entry.supplied_required_field" : "entry.omitted_optional_field";
                res.mockDerived = field.required ? "required_custom_field" : "optional_custom_field";
                json(res, 201, record);
                return "handled";
            }
            if (lockSnapshot) {
                const project = state.projects.find((row) => row.id === body?.projectId);
                const task = tasks.find((row) => row.id === body?.taskId);
                const cutoff = Date.parse(lockSnapshot.lockTimeEntries);
                const start = Date.parse(body?.start);
                const end = Date.parse(body?.end);
                if (resource !== "time-entries" || ownerId !== userId || url.search || workspace.featureSubscriptionType !== "TRIAL" ||
                    !isDeepStrictEqual(workspace.workspaceSettings, lockSnapshot) ||
                    project?.workspaceId !== workspaceId || project.public !== true || project.archived !== false ||
                    (body.taskId !== undefined && (task?.projectId !== project.id || task.status !== "ACTIVE" ||
                        (task.workspaceId !== undefined && task.workspaceId !== workspaceId))) ||
                    typeof body.description !== "string" || !body.description.trim() ||
                    Object.keys(body).some((k) => !["projectId", "taskId", "description", "start", "end"].includes(k)) ||
                    ![-120000, 0, 120000].includes(start - cutoff) || end - start !== 60000 ||
                    ![body.start, body.end].every((s) => typeof s === "string" && /(?:Z|[+-]\d\d:\d\d)$/.test(s))) {
                    res.mockDerived = "unmeasured_lock_control";
                    return "not_found";
                }
                const locked = start < cutoff;
                const rule = lockSnapshot.automaticLock ? "automatic_lock" : "fixed_lock";
                if (locked && !owner) return refuse(403, { code: 1003 }, "entry.create_locked", rule);
                const isoInstant = (ms) => new Date(ms).toISOString().replace(".000Z", "Z");
                const record = entry(nextId(), body.description, userId, isoInstant(start), isoInstant(end),
                    project.id, body.taskId ?? null);
                record.isLocked = locked;
                record.tagIds = null;
                state.entries.push(record);
                res.mockCase = locked ? "entry.create_locked" : "entry.create_unlocked";
                res.mockDerived = rule;
                json(res, 201, record);
                return "handled";
            }
            const kind = body.projectId ? kindOf(body.projectId) : null;
            if (body.projectId && kind === null) return refuse(400, { message: "Project doesn't belong to Workspace", code: 501 }, null);
            const complete = body.end != null;
            const finishedOwn = ownerId === userId && complete && !body.taskId;
            const target = state.scenarios && body.projectId ? state.projects.find((row) => row.id === body.projectId) : null;
            const locked = state.scenarios?.includes("locked") && finishedOwn &&
                (!body.projectId || (target?.public && !target.archived)) && Date.parse(body.start) < Date.parse(settings.lockTimeEntries);
            const archived = state.scenarios?.includes("archived") && finishedOwn && target?.public && target.archived;
            if (locked && !owner) return refuse(403, { code: 1003 }, "entry.create_locked", "fixed_lock");
            if (archived && !owner) return refuse(400, { code: 501 }, "entry.create_archived", "archived_project");
            if (state.scenarios?.includes("required-custom-fields") && finishedOwn && !locked && !archived &&
                (!body.projectId || (target?.public && !target.archived)) && body.customFields === undefined &&
                body.customFieldValues === undefined && state.customFields.some((item) => item.id === FX.customField.id && item.required)) {
                return refuse(400, { code: 501 }, "entry.omitted_required_text", "required_custom_field");
            }
            let caseId;
            let derived = locked ? "fixed_lock" : archived ? "archived_project" : undefined;
            if (ownerId !== userId) caseId = cases.has("entry.create_for_other_switch_on") ? "entry.create_for_other_switch_on" : "entry.create_for_other";
            else if (kind === "hidden") caseId = "entry.create_on_hidden_project";
            else if (profile === "f" && body.projectId && cases.has("entry.create_past_without_tag")) {
                const lacks = !body.description ? "description" : (body.tagIds ?? []).length === 0 ? "tag" : null;
                if (!complete) caseId = lacks ? "timer.start_without_tag_or_description" : "timer.start_with_task";
                else caseId = lacks ? "entry.create_past_without_" + lacks : "entry.create_past_with_tag_and_description";
            } else if (!complete) {
                caseId = body.taskId ? "timer.start_with_task" : "timer.start_without_task";
                if (!body.projectId) derived = "no_project";
            } else if (!body.projectId) caseId = "entry.create_past_without_project";
            else if (!body.taskId) caseId = "entry.create_past_without_task";
            else if (kind === "public") caseId = "entry.create_on_public_project";
            else if (String(body.start).slice(0, 10) === new Date().toISOString().slice(0, 10)) caseId = "entry.create_today_complete";
            else caseId = body.description ? "entry.create_past_with_task" : "entry.create_past_bare";
            return answer(caseId, () => {
                if (!complete) {
                    for (const running of state.entries) {
                        if (running.userId === ownerId && !running.timeInterval.end) {
                            running.timeInterval.end = body.start;
                            running.timeInterval.duration = isoDuration(running.timeInterval.start, body.start);
                        }
                    }
                }
                const record = entry(nextId(), body.description ?? "", ownerId, body.start, body.end ?? null, body.projectId ?? null, body.taskId ?? null);
                record.tagIds = body.tagIds ?? [];
                if (locked) record.isLocked = true;
                record.billable = body.billable ?? false;
                state.entries.push(record);
                return record;
            }, { derived });
        };
        const inApprovedPeriod = (record) => {
            const start = Date.parse(record.timeInterval.start);
            return state.approvals.some((item) =>
                item.status?.state === "APPROVED" &&
                item.type !== "EXPENSE" &&
                item.owner?.userId === record.userId &&
                start >= Date.parse(item.dateRange.start) &&
                start <= Date.parse(item.dateRange.end),
            );
        };
        const listEntries = (ownerId) => {
            const query = url.searchParams;
            let rows = state.entries.filter((item) => item.userId === ownerId);
            if (query.get("in-progress") === "true") rows = rows.filter((item) => !item.timeInterval.end);
            // This server has one caller, the user of its role, whoever is listed. The twin reads the bounds the same way.
            const listed = entriesInListWindow(rows, { start: query.get("start"), end: query.get("end") },
                state.users.find((user) => user.id === userId)?.settings?.timeZone);
            if (listed.refused) throw new Error("The mock has no reading for this time-entry list window. " + listed.refused[0] +
                " Give the calling user a settings.timeZone and send RFC3339 bounds.");
            rows = listed.rows;
            const description = query.get("description");
            if (description) rows = rows.filter((item) => item.description.toLowerCase().includes(description.toLowerCase()));
            const projectId = query.get("project");
            if (projectId) rows = rows.filter((item) => item.projectId === projectId);
            const taskId = query.get("task");
            if (taskId) rows = rows.filter((item) => item.taskId === taskId);
            rows = [...rows].reverse().sort((left, right) => Date.parse(right.timeInterval.start) - Date.parse(left.timeInterval.start));
            return list(query.get("hydrated") === "true" ? rows.map(hydrate) : rows);
        };

        const changeEntry = (record, { id: _id, start, end, ...fields }) => {
            Object.assign(record, fields);
            if (start !== undefined) record.timeInterval.start = start;
            if (end !== undefined) record.timeInterval.end = end;
            record.timeInterval.duration = record.timeInterval.end ? isoDuration(record.timeInterval.start, record.timeInterval.end) : null;
            if (state.scenarios?.includes("locked")) record.isLocked = Boolean(record.timeInterval.end) && Date.parse(record.timeInterval.start) < Date.parse(settings.lockTimeEntries);
            return record;
        };
        if (resource === "time-entries") {
            if (rest.length === 1 && method === "POST") return createEntry(userId);
            if (rest.length === 3 && id === "status" && sub === "in-progress" && method === "GET") {
                return answer("entries.in_progress", () => list(state.entries.filter((item) => !item.timeInterval.end)));
            }
            if (rest.length === 2) {
                const record = state.entries.find((item) => item.id === id);
                if (!record) return unmeasured();
                const own = record.userId === userId;
                if ((method === "PUT" || method === "DELETE") && inApprovedPeriod(record)) {
                    const caseId = method === "PUT" ? "entry.update_in_approved_week" : "entry.delete_in_approved_week";
                    return refuse(403, ROLE_ERRORS.approvedEntry, caseId, measured(caseId) ? undefined : "approved_entry");
                }
                if (method === "GET") {
                    return own
                        ? answer("entry.get_own", () => (url.searchParams.get("hydrated") === "true" ? hydrate(record) : record))
                        : answer("entries.list_other", () => record, { derived: "other_entry" });
                }
                if (method === "PUT") {
                    const body = await readBody(req);
                    if (sealed(record, body.start)) return refuseSealed("entry.update_own");
                    if (own && body.projectId && kindOf(body.projectId) === "hidden" && deniedHidden()) {
                        return refuse(400, ROLE_ERRORS.hiddenProject, "entry.create_on_hidden_project", "hidden_project");
                    }
                    if (!body.projectId && settings.forceProjects) return refuse(400, ROLE_ERRORS.projectRequired, "entry.update_own", "no_project");
                    const task = body.taskId ? tasks.find((row) => row.id === body.taskId) : undefined;
                    if (task && task.projectId !== body.projectId) return refuse(400, ROLE_ERRORS.taskOfOtherProject, "entry.update_own", "task_of_other_project");
                    const replaced = { ...body, projectId: body.projectId || null, taskId: body.taskId || null };
                    return answer(own ? "entry.update_own" : measured("entry.update_other_switch_on") ? "entry.update_other_switch_on" : "entry.update_other", () => changeEntry(record, replaced));
                }
                if (method === "DELETE") {
                    if (sealed(record)) return refuseSealed("entry.delete_own");
                    const switchOn = !own && measured("entry.delete_other_switch_on");
                    return answer(own ? "entry.delete_own" : switchOn ? "entry.delete_other_switch_on" : "entry.update_other", () => {
                        state.entries.splice(state.entries.indexOf(record), 1);
                        return {};
                    }, own || switchOn ? {} : { derived: "other_entry" });
                }
            }
            return unmeasured();
        }
        if (resource === "user" && sub === "time-entries" && rest.length === 5 && rest[4] === "duplicate" && method === "POST" && id === userId) {
            const record = state.entries.find((item) => item.id === subId);
            if (record?.userId !== userId) return unmeasured();
            if (sealed(record)) return refuseSealed("entry.duplicate_own");
            return answer("entry.duplicate_own", () => {
                const copy = { ...structuredClone(record), id: nextId() };
                state.entries.push(copy);
                return copy;
            });
        }
        if (resource === "user" && sub === "time-entries" && rest.length === 3) {
            if (method === "GET") return answer(id === userId ? "entries.list_own_hydrated" : "entries.list_other", () => listEntries(id));
            if (method === "POST") return createEntry(id);
            if (method === "PUT" && id === userId) {
                const body = await readBody(req);
                const changes = (Array.isArray(body) ? body : []).map((change) => ({ change, record: state.entries.find((item) => item.id === change.id) }));
                if (changes.length === 0 || changes.some(({ record }) => record?.userId !== userId)) return unmeasured();
                if (changes.some(({ change, record }) => sealed(record, change.start))) return refuseSealed("entries.bulk_edit_own");
                return answer("entries.bulk_edit_own", () => changes.map(({ change, record }) => changeEntry(record, change)));
            }
            if (method === "PATCH" && fieldControl) {
                const body = await readBody(req);
                const running = state.entries.filter((item) => !item.timeInterval.end);
                const [timer] = running;
                const started = fieldTimers.get(timer);
                const field = currentEntryField(timer?.projectId ?? undefined);
                if (id !== userId || running.length !== 1 || !started || !isDeepStrictEqual(started.entry, timer) ||
                    !field || started.required !== field.required || !fieldStopTypes.has(field.type) ||
                    !fieldInstant(body?.end) || Object.keys(body).length !== 1 ||
                    Date.parse(body.end) <= Date.parse(timer.timeInterval.start)) return unmeasuredField();
                if (field.required) return refuse(400, { code: 501 }, "timer.stop_omitted_required_field", "required_custom_field");
                res.mockCase = "timer.stop_omitted_optional_field";
                res.mockDerived = "optional_custom_field";
                json(res, 200, changeEntry(timer, { end: fieldTimestamp(body.end) }));
                return "handled";
            }
            if (method === "PATCH" && id === userId) {
                const running = state.entries.find((item) => item.userId === userId && !item.timeInterval.end);
                const body = await readBody(req);
                if (!running) return refuse(404, { message: "Currently running time entry doesn't exist on workspace " + workspaceId + " for user " + userId, code: 404 }, null);
                if (sealed(running)) return refuseSealed("timer.stop_without_task");
                if (!running.projectId && settings.forceProjects) return refuse(400, ROLE_ERRORS.projectRequired, "timer.stop_without_task", "no_project");
                if (profile === "f" && cases.has("timer.stop_without_tag_or_description") && (!running.description || (running.tagIds ?? []).length === 0)) {
                    return answer("timer.stop_without_tag_or_description", () => running, { errorBody: running.description ? ROLE_ERRORS.tagRequired : ROLE_ERRORS.descriptionRequired });
                }
                return answer(running.taskId ? "timer.stop_with_task" : "timer.stop_without_task", () => {
                    running.timeInterval.end = body.end ?? new Date().toISOString();
                    running.timeInterval.duration = isoDuration(running.timeInterval.start, running.timeInterval.end);
                    return running;
                });
            }
            return unmeasured();
        }

        if (resource === "reports" && rest.length === 2 && method === "POST" && ["detailed", "summary", "weekly"].includes(id)) {
            const body = await readBody(req);
            res.mockBody = body;
            const ids = body.users?.ids ?? [];
            const ownOnly = ids.length > 0 && ids.every((value) => value === userId) && body.users?.contains !== "DOES_NOT_CONTAIN";
            const everyone = cases.get("report.detailed_everyone");
            const seesOthers = !everyone || !String(everyone.observed ?? "").includes("own_rows_only");
            const asksForAmounts = body.amountShown !== "HIDE_AMOUNT" && cases.has("report.summary_amounts");
            const caseId = id === "weekly" ? "report.weekly_own" : asksForAmounts ? "report.summary_amounts" :
                id === "summary" ? "report.summary_own" : ownOnly ? "report.detailed_own" : "report.detailed_everyone";
            const configured = state.reportRounding !== undefined;
            if (measureFixture && cases.get(caseId)?.status === 200 &&
                ["COST", "PROFIT", "EARNED", "HIDE_AMOUNT"].includes(body.amountShown)) {
                const measured = owner && fixtureMeasure(body, id, workspace, userId, state, reportRow);
                if (measured) return answer(caseId, () => measured, { derived: "owner_report_measure" });
                if (body.amountShown === "COST" || body.amountShown === "PROFIT") {
                    res.mockDerived = "unmeasured_report_measure";
                    return "not_found";
                }
            }
            if (id === "weekly") return answer(caseId, () => ({ totals: [], groupOne: [] }));
            const groups = body.summaryFilter?.groups ?? ["PROJECT"], tagged = body.tags?.ids?.length ? tagTest(body.tags) : () => true;
            if (id === "summary" && ["TASK", "TIMEENTRY"].includes(groups[0])) {
                return refuse(400, { code: 501, message: "First group cannot be null, DESCRIPTION or TASK" }, caseId, "summary_first_group");
            }
            if (!tagged || (id === "summary" && groups.some((group) => !Object.hasOwn(summaryKeys, group)))) {
                res.mockDerived = "unmodeled_report_input";
                return "not_found";
            }
            return answer(caseId, () => {
                const priced = configured || state.scenarios?.includes("multiple-currencies");
                const round = configured && body.rounding === true ? reportRounder(roundingProfiles.get(state.reportRounding)) : undefined;
                const takes = (filter, value) => !filter?.ids?.length || filter.ids.includes(value) === (filter.contains !== "DOES_NOT_CONTAIN");
                // A running entry is in no report (report-surface-edges.json rows 144 to 149).
                let rows = state.entries.filter((item) => item.timeInterval.end && (item.userId === userId || seesOthers));
                rows = rows.filter((item) => takes(body.users, item.userId) && takes(body.projects, item.projectId) && takes(body.tasks, item.taskId) &&
                    tagged(item.tagIds ?? []));
                if (body.dateRangeStart) rows = rows.filter((item) => Date.parse(item.timeInterval.start) >= Date.parse(body.dateRangeStart));
                if (body.dateRangeEnd) {
                    const end = Date.parse(body.dateRangeEnd);
                    rows = rows.filter((item) => configured ? Date.parse(item.timeInterval.start) < end : Date.parse(item.timeInterval.start) <= end);
                }
                if (body.description) rows = rows.filter((item) => item.description.toLowerCase().includes(String(body.description).toLowerCase()));
                const earned = priced && (body.amountShown === undefined || body.amountShown === "EARNED");
                if (priced && body.withoutDescription === true) rows = rows.filter((item) => item.description === "");
                if (priced && typeof body.billable === "boolean") rows = rows.filter((item) => item.billable === body.billable);
                const reportRows = rows.map((item) => reportRow(item, earned, round)).filter((item) => takes(body.clients, item.clientId));
                const totalTime = reportRows.reduce((sum, item) => sum + item.timeInterval.duration, 0);
                const totalBillableTime = priced ? reportRows.reduce((sum, item) => sum + (item.billable ? item.timeInterval.duration : 0), 0) : 0;
                const totals = [{
                    _id: "", totalTime, totalBillableTime, entriesCount: reportRows.length, totalAmount: null, amounts: [],
                    ...(earned && { numOfCurrencies: workspace.currencies.length, ...fixtureEarnings(reportRows, true, configured) }),
                }];
                if (id === "detailed") {
                    const { page: number = 1, pageSize = 50 } = body.detailedFilter ?? {};
                    return { totals, timeentries: reportRows.slice((number - 1) * pageSize, number * pageSize) };
                }
                const group = (items, depth) => {
                    if (depth >= groups.length) return undefined;
                    const buckets = new Map();
                    for (const item of items) {
                        const [key, name] = summaryKeys[groups[depth]](item);
                        if (!buckets.has(key)) buckets.set(key, { _id: key, name, duration: 0, amount: priced ? undefined : 0, amounts: [], items: [] });
                        const bucket = buckets.get(key);
                        bucket.duration += item.timeInterval.duration;
                        bucket.items.push(item);
                    }
                    return [...buckets.values()].map(({ items: inner, ...bucket }) => {
                        if (earned) Object.assign(bucket, fixtureEarnings(inner, false, configured));
                        const children = group(inner, depth + 1);
                        return children ? { ...bucket, children } : bucket;
                    });
                };
                return { totals, groupOne: group(reportRows, 0) ?? [] };
            });
        }

        if (resource === "approval-requests") {
            if (rest.length === 1 && method === "GET") {
                return answer(switched("approvals.list_pending"), () => {
                    const wanted = url.searchParams.get("status") ?? "PENDING";
                    const rows = state.approvals.filter((item) => item.status.state === wanted);
                    return list(
                        rows.map((item) => ({
                            approvalRequest: item,
                            entries: state.entries.filter((row) => row.userId === item.owner.userId).map(hydrate),
                            expenses: [],
                            trackedTime: "PT1H",
                            billableTime: "PT0S",
                            breakTime: "PT0S",
                            approvedTime: "PT0S",
                            pendingTime: "PT1H",
                            billableAmount: null,
                            costAmount: null,
                            expenseTotal: null,
                        })),
                    );
                });
            }
            if (rest.length === 1 && method === "POST") {
                const body = await readBody(req);
                return answer("approval.submit_own", () => {
                    const record = approval(nextId(), userId, String(body.periodStart ?? at(0, 0)), "PENDING");
                    state.approvals.push(record);
                    return record;
                });
            }
            if (rest.length === 2 && method === "POST" && id === "resubmit-entries-for-approval") {
                const body = await readBody(req);
                if (!body.type && measured("approval.resubmit_own_without_type")) return refuse(400, ROLE_ERRORS.typeMissing, "approval.resubmit_own_without_type");
                const pending = state.approvals.find((item) => item.owner.userId === userId && item.status.state === "PENDING" && (item.type ?? "TIMESHEET") === body.type);
                if (!pending) return unmeasured();
                return answer(body.type === "EXPENSE" ? "approval.resubmit_own_expense" : "approval.resubmit_own", () => pending);
            }
            if (rest.length === 2 && method === "POST" && (id === "TIMESHEET" || id === "EXPENSE")) {
                const body = await readBody(req);
                return answer(id === "EXPENSE" ? "approval.submit_own_expense" : "approval.submit_own", () => {
                    const record = { ...approval(nextId(), userId, String(body.periodStart ?? at(0, 0)), "PENDING"), type: id };
                    state.approvals.push(record);
                    return record;
                }, id === "EXPENSE" ? {} : { derived: "timesheet_type" });
            }
            if (rest.length === 4 && subId === "resubmit-entries-for-approval" && method === "POST" && id === "users" && sub !== userId) {
                const body = await readBody(req);
                if (!body.type && measured("approval.resubmit_for_other_without_type")) return refuse(400, ROLE_ERRORS.typeMissing, "approval.resubmit_for_other_without_type");
                const pending = state.approvals.find((item) => item.owner.userId === sub && item.status.state === "PENDING" && (item.type ?? "TIMESHEET") === body.type);
                if (!pending) return unmeasured();
                return answer("approval.resubmit_for_other", () => pending);
            }
            if (rest.length === 4 && subId === "EXPENSE" && method === "POST" && id === "users" && sub !== userId && measured("approval.submit_for_other_expense")) {
                const body = await readBody(req);
                return answer("approval.submit_for_other_expense", () => {
                    const record = { ...approval(nextId(), sub, String(body.periodStart ?? at(0, 0)), "PENDING"), type: "EXPENSE" };
                    state.approvals.push(record);
                    return record;
                });
            }
            if ((rest.length === 3 || (rest.length === 4 && subId === "TIMESHEET")) && method === "POST" && id === "users" && sub !== userId) {
                const body = await readBody(req);
                return answer("approval.submit_for_other", () => {
                    const record = approval(nextId(), sub, String(body.periodStart ?? at(0, 0)), "PENDING");
                    state.approvals.push(record);
                    return record;
                }, rest.length === 4 ? { derived: "timesheet_type" } : {});
            }
            if (rest.length === 2 && method === "PATCH") {
                const record = state.approvals.find((item) => item.id === id);
                if (!record) return unmeasured();
                const body = await readBody(req);
                const own = record.owner.userId === userId;
                if (own && body.state !== "WITHDRAWN_SUBMISSION") return unmeasured();
                const expense = record.type === "EXPENSE" && measured("approval.approve_other_expense");
                const decision = expense ? "approval.approve_other_expense" : switched("approval.approve_other");
                const noApprover = !expense && decision.endsWith("_switch_on") && cases.get(decision).status >= 400;
                const withdrawal = body.state === "WITHDRAWN_APPROVAL" && !noApprover && measured("approval.withdraw_approval_other");
                return answer(
                    own ? "approval.withdraw_own" : withdrawal ? switched("approval.withdraw_approval_other") : decision,
                    () => {
                        record.status = { ...record.status, state: body.state, updatedBy: userId, updatedByUserName: userName(userId), note: body.note ?? "" };
                        return record;
                    },
                    noApprover && body.state === "WITHDRAWN_APPROVAL" ? { derived: "refused_like_approval" } : {},
                );
            }
            return unmeasured();
        }

        if (resource === "time-off") {
            if (id === "policies" && rest.length === 3 && method !== "GET") {
                const record = state.policies.find((item) => item.id === sub);
                if (!record) return unmeasured();
                if (method === "DELETE") {
                    return answer("time_off.policy_delete", () => {
                        state.policies.splice(state.policies.indexOf(record), 1);
                        return record;
                    });
                }
                const body = await readBody(req);
                if (method === "PUT") return answer("time_off.policy_update", () => Object.assign(record, body));
                if (method === "PATCH") return answer("time_off.policy_archive", () => Object.assign(record, { archived: body.status === "ARCHIVED" }));
                return unmeasured();
            }
            if (id === "balance" && sub === "assignment" && rest.length === 3 && method === "POST") {
                const body = await readBody(req);
                return answer("time_off.balance_assignment_create", () => {
                    const rows = (body.userIds ?? []).map((grantedTo) => ({ id: nextId(), userId: grantedTo, policyId: body.policyId, balance: body.balance, note: body.note ?? "" }));
                    state.balanceAssignments = [...(state.balanceAssignments ?? []), ...rows];
                    return rows;
                });
            }
            if (id === "balance" && sub === "assignment" && rest.length === 8 && rest[4] === "user" && rest[6] === "policy" && (method === "PUT" || method === "DELETE")) {
                const record = (state.balanceAssignments ?? []).find((item) => item.id === subId && item.userId === rest[5] && item.policyId === rest[7]);
                if (!record) return unmeasured();
                const body = await readBody(req);
                if (method === "PUT") {
                    return answer("time_off.balance_assignment_update", () => {
                        record.balance += Number(body.balanceChange ?? 0);
                        return {};
                    });
                }
                return answer("time_off.balance_assignment_delete", () => {
                    state.balanceAssignments = state.balanceAssignments.filter((item) => item !== record);
                    return {};
                });
            }
            if (id === "balance" && sub === "assignment" && rest.length === 7 && rest[3] === "user" && rest[5] === "policy" && method === "GET") {
                return answer("time_off.balance_assignments_list", () => (state.balanceAssignments ?? []).filter((item) => item.userId === rest[4] && item.policyId === rest[6]));
            }
            if (id === "policies" && rest.length === 2 && method === "GET") return answer("time_off.policies_list", () => list(state.policies));
            if (id === "requests" && rest.length === 2 && method === "POST") {
                const body = await readBody(req);
                return answer("time_off.requests_list", () => {
                    const everyone = owner || role === "team_manager";
                    let rows = state.timeOffRequests.filter((item) => everyone || item.userId === userId);
                    const wanted = (body.users ?? []).filter(Boolean);
                    if (wanted.length) rows = rows.filter((item) => wanted.includes(item.userId));
                    const statuses = (body.statuses ?? []).filter((value) => value !== "ALL");
                    if (statuses.length) rows = rows.filter((item) => statuses.includes(item.status.statusType));
                    const number = Number(body.page ?? 1);
                    const size = Number(body.pageSize ?? 50);
                    return { count: rows.length, requests: rows.slice((number - 1) * size, number * size) };
                });
            }
            if (id === "policies" && rest.length === 2 && method === "POST") {
                const body = await readBody(req);
                return answer("time_off.policy_create", () => {
                    const record = { ...state.policies[0], ...body, id: nextId() };
                    state.policies.push(record);
                    return record;
                });
            }
            if (id === "policies" && rest[3] === "users" && rest[5] === "requests" && rest.length === 6 && method === "POST" && state.policies.some((item) => item.id === sub)) {
                const body = await readBody(req);
                return answer("time_off.request_for_other", () => {
                    const period = body.timeOffPeriod?.period ?? {};
                    const record = timeOff(nextId(), rest[4], String(period.start ?? at(1, 0)).slice(0, 10), period.days ?? 1, body.note);
                    state.timeOffRequests.push(record);
                    return record;
                });
            }
            if (id === "balance" && sub === "policy" && rest.length === 4 && method === "PATCH") return answer("time_off.balance_change", () => ({}));
            if (id === "policies" && rest[3] === "requests" && rest.length === 4 && method === "POST") {
                const body = await readBody(req);
                if (!state.policies.some((item) => item.id === sub)) return unmeasured();
                return answer("time_off.request_own", () => {
                    const period = body.timeOffPeriod?.period ?? {};
                    const start = String(period.start ?? at(1, 0)).slice(0, 10);
                    const days = period.days ?? (period.end ? Math.max(1, Math.round((Date.parse(String(period.end).slice(0, 10)) - Date.parse(start)) / 86400000) + 1) : 1);
                    const record = timeOff(nextId(), userId, start, days, body.note);
                    state.timeOffRequests.push(record);
                    return record;
                });
            }
            if (id === "policies" && rest[3] === "requests" && rest.length === 5 && (method === "DELETE" || method === "PATCH")) {
                const record = state.timeOffRequests.find((item) => item.id === rest[4]);
                if (!record) return unmeasured();
                const own = record.userId === userId;
                if (method === "DELETE") {
                    if (!own) return unmeasured();
                    return answer("time_off.withdraw_own", () => {
                        state.timeOffRequests.splice(state.timeOffRequests.indexOf(record), 1);
                        return record;
                    });
                }
                if (own) return unmeasured();
                const body = await readBody(req);
                return answer("time_off.approve_other", () => {
                    record.status = { ...record.status, statusType: body.status ?? "APPROVED", changedByUserId: userId, changedByUserName: userName(userId), note: body.note ?? null };
                    return record;
                });
            }
            if (id === "balance" && sub === "user" && rest.length === 4 && method === "GET" && subId === userId) {
                return answer("time_off.balance_own", () => ({
                    count: state.policies.length,
                    balances: state.policies.map((policy) => ({ id: nextId(), workspaceId, policyId: policy.id, policyName: policy.name, policyArchived: false, policyTimeUnit: "DAYS", userId, userName: userName(userId), status: "ACTIVE", balance: 20, used: 0, total: 20, negativeBalanceLimit: null })),
                }));
            }
            return unmeasured();
        }

        if (resource === "expenses") {
            if (rest.length === 1 && method === "GET") {
                return answer("expenses.list", () => {
                    const wanted = url.searchParams.get("user-id");
                    const rows = page(expenses.filter((item) => !wanted || item.userId === wanted), url);
                    return { expenses: { count: rows.length, expenses: rows }, dailyTotals: [], weeklyTotals: [] };
                });
            }
            if (rest.length === 2 && id === "categories" && method === "GET") {
                return answer("expenses.categories_list", () => ({ count: state.expenseCategories.length, categories: page(state.expenseCategories, url) }));
            }
            if (rest.length === 1 && method === "POST") {
                const form = Object.fromEntries(await new Response(req, { headers: { "content-type": req.headers["content-type"] } }).formData());
                const forOther = Boolean(form.userId) && form.userId !== userId;
                return answer(forOther && !owner ? switched("expense.create_for_other") : "expense.create_own", () => {
                    const record = { workspaceId, locked: false, fileId: "", billable: false, notes: "", ...form, id: nextId(), userId: form.userId || userId, amount: Number(form.amount), total: Math.round(Number(form.amount) * 100), quantity: 1 };
                    expenses.push(record);
                    return record;
                }, forOther ? { derived: "owner_any_target" } : {});
            }
            if (rest.length === 2 && method === "GET") {
                const record = expenses.find((item) => item.id === id);
                if (!record || (role === "member" && record.userId !== userId)) return unmeasured();
                return answer("expense.get_of_member", () => record);
            }
            if (rest.length === 2 && id === "categories" && method === "POST") {
                const body = await readBody(req);
                return answer("expense_category.create", () => {
                    const record = { ...state.expenseCategories[0], id: nextId(), name: body.name ?? "Mock category", archived: false };
                    state.expenseCategories.push(record);
                    return record;
                });
            }
            if (id === "categories" && (rest.length === 3 || (rest.length === 4 && subId === "status"))) {
                const record = state.expenseCategories.find((item) => item.id === sub);
                if (!record) return unmeasured();
                if (rest.length === 4 && method === "PATCH") {
                    const body = await readBody(req);
                    return answer("expense_category.archive", () => Object.assign(record, { archived: body.archived === true }));
                }
                if (rest.length === 3 && method === "PUT") {
                    const body = await readBody(req);
                    return answer("expense_category.update", () => Object.assign(record, { name: body.name ?? record.name }));
                }
                if (rest.length === 3 && method === "DELETE") {
                    return answer("expense_category.delete", () => {
                        state.expenseCategories.splice(state.expenseCategories.indexOf(record), 1);
                        return record;
                    });
                }
                return unmeasured();
            }
            if (rest.length === 2 && method === "PUT") {
                const record = expenses.find((item) => item.id === id);
                if (!record || record.userId === userId || !measured("expense.update_other_switch_on")) return unmeasured();
                const form = Object.fromEntries(await new Response(req, { headers: { "content-type": req.headers["content-type"] } }).formData());
                delete form.changeFields;
                return answer("expense.update_other_switch_on", () => Object.assign(record, form, { amount: Number(form.amount ?? record.amount) }));
            }
            if (rest.length === 2 && method === "DELETE") {
                const record = expenses.find((item) => item.id === id);
                if (!record) return unmeasured();
                const own = record.userId === userId;
                if (!own && !measured("expense.delete_other_switch_on")) return unmeasured();
                return answer(own ? "expense.delete_own" : "expense.delete_other_switch_on", () => {
                    expenses.splice(expenses.indexOf(record), 1);
                    return {};
                });
            }
            return unmeasured();
        }

        if (resource === "scheduling" && id === "assignments") {
            const route = rest.slice(2).join("/");
            if (route === "projects/totals" && method === "GET") return ifMeasured("scheduling.project_totals_all", () => list([]));
            if (route === "projects/totals" && method === "POST") return ifMeasured("scheduling.project_totals_search", () => list([]));
            if (route === "publish" && method === "PUT" && measured("assignments.publish")) {
                const body = await readBody(req);
                return answer("assignments.publish", () => {
                    for (const item of state.assignments) if (item.period.start >= String(body.start) && item.period.end <= String(body.end)) item.published = true;
                    return {};
                });
            }
            const copied = rest.length === 4 && subId === "copy" && method === "POST" ? state.assignments.find((item) => item.id === sub) : null;
            if (copied && measured("assignment.copy")) {
                const body = await readBody(req);
                return answer("assignment.copy", () => {
                    const copy = { ...copied, id: nextId(), userId: body.userId ?? copied.userId };
                    state.assignments.push(copy);
                    return [copy];
                });
            }
            const series = rest.length === 4 && sub === "series" && method === "PUT" ? state.assignments.find((item) => item.id === subId) : null;
            if (series) return ifMeasured("assignment.series_change", () => [series]);
        }
        if (resource === "scheduling" && id === "assignments" && sub === "recurring") {
            const change = (caseId) => (measured(caseId) ? [caseId, {}] : ["assignment.create", { derived: "assignment_write" }]);
            if (rest.length === 3 && method === "POST") {
                const body = await readBody(req);
                return answer("assignment.create", () => {
                    const { start, end, ...fields } = body;
                    const record = { billable: false, includeNonWorkingDays: false, note: null, published: false, ...fields, id: nextId(), workspaceId, period: { start, end } };
                    state.assignments.push(record);
                    return [record];
                });
            }
            const record = state.assignments.find((item) => item.id === subId);
            if (rest.length === 4 && record && method === "PATCH") {
                const body = await readBody(req);
                const [caseId, context] = change("assignment.update");
                return answer(caseId, () => {
                    const { start, end, ...fields } = body;
                    delete fields.seriesUpdateOption;
                    Object.assign(record, fields, { period: { start: start ?? record.period.start, end: end ?? record.period.end } });
                    return [record];
                }, context);
            }
            if (rest.length === 4 && record && method === "DELETE") {
                const [caseId, context] = change("assignment.delete");
                return answer(caseId, () => {
                    state.assignments.splice(state.assignments.indexOf(record), 1);
                    return [record];
                }, context);
            }
            return unmeasured();
        }

        if (resource === "scheduling" && id === "assignments" && method === "GET") {
            if (rest.length === 3 && sub === "all") {
                    return answer(cases.has("scheduling.assignments_list_switch_on") ? "scheduling.assignments_list_switch_on" : "scheduling.assignments_list", () => list(state.assignments));
                }
            if (rest.length === 5 && sub === "users" && subId === userId && rest[4] === "totals") {
                return answer("scheduling.totals_own", () => ({ userId, workspaceId, totalHours: 0, capacityPerDay: 28800, workingDays: ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY"], totalHoursPerDay: [] }));
            }
        }

        if (resource === "users" && method === "GET") {
            if (rest.length === 1) {
                return answer("users.list", () => {
                    let rows = named(state.users, url);
                    const email = url.searchParams.get("email");
                    if (email) rows = rows.filter((item) => item.email.toLowerCase().includes(email.toLowerCase()));
                    // As the twin does: `status` selects by the user's membership of this workspace, not by the account status.
                    const here = (item) => (item.memberships ?? []).filter((row) => row.membershipType === "WORKSPACE" && row.targetId === workspaceId);
                    const status = url.searchParams.get("status");
                    if (status && status !== "ALL") rows = rows.filter((item) => here(item)[0]?.membershipStatus === status);
                    const asked = url.searchParams.get("memberships") === "WORKSPACE";
                    const withRoles = url.searchParams.get("include-roles") === "true";
                    return list(rows.map(({ roles, ...row }) => ({ ...shownUser(row, asked && here(row)), ...(withRoles && { roles }) })));
                });
            }
            if (rest.length === 3 && sub === "managers" && id === userId) return answer("users.managers_own", () => list([]));
        }
        if (resource === "users" && rest.length === 3 && sub === "roles" && (method === "POST" || method === "DELETE")) {
            return ifMeasured(method === "POST" ? "user.role_grant" : "user.role_revoke", () => (method === "POST" ? [{ userId: id, role: "PROJECT_MANAGER" }] : {}));
        }
        if (resource === "users" && rest.length === 3 && sub === "cost-rate" && method === "PUT") return ifMeasured("user.cost_rate_set", () => ({}));
        if (resource === "users" && rest.length === 2 && method === "PUT" && !owner) return ifMeasured("user.status_set", () => ({}));
        if (resource === "users" && method === "PUT" && rest.length === 3 && sub === "hourly-rate") {
            const known = state.users.some((item) => item.id === id);
            if (owner) return known || !measured("user.rate_set_unknown") ? unmeasured() : refuse(400, ROLE_ERRORS.unknownUser, "user.rate_set_unknown");
            if (known) return answer("user.rate_set", () => ({}));
            return answer("user.rate_set_unknown", () => ({}));
        }
        if (resource === "user-groups" && method !== "GET") {
            const body = method === "DELETE" ? {} : await readBody(req);
            if (rest.length === 1 && method === "POST") {
                if (state.groups.some((item) => item.name === body.name)) return refuse(400, { message: "User group with name '" + body.name + "' already exists", code: 501 }, "group.create", "repeat_name");
                return answer("group.create", () => {
                    const record = { id: nextId(), name: body.name ?? "Mock Group", workspaceId, userIds: [] };
                    state.groups.push(record);
                    return record;
                });
            }
            const record = state.groups.find((item) => item.id === id);
            if (!record) return unmeasured();
            if (rest.length === 2 && method === "PUT") {
                if (cases.get("group.update")?.status === 400) {
                    if (state.groups.some((item) => item.name === body.name)) return refuse(400, { message: "User group with name '" + body.name + "' already exists", code: 501 }, "group.update");
                    res.mockCase = "group.update";
                    res.mockDerived = "new_name";
                    json(res, 200, Object.assign(record, { name: body.name ?? record.name }));
                    return "handled";
                }
                return answer("group.update", () => Object.assign(record, { name: body.name ?? record.name }));
            }
            if (rest.length === 2 && method === "DELETE") {
                return answer("group.delete", () => {
                    state.groups.splice(state.groups.indexOf(record), 1);
                    return record;
                });
            }
            if (rest.length === 4 && sub === "users" && method === "DELETE") return ifMeasured("group.remove_user", () => Object.assign(record, { userIds: (record.userIds ?? []).filter((item) => item !== subId) }));
            if (rest.length === 3 && sub === "users" && method === "POST") return answer("group.add_user", () => Object.assign(record, { userIds: [...new Set([...(record.userIds ?? []), body.userId])] }));
            return unmeasured();
        }
        if (resource === "user-groups" && rest.length === 1 && method === "GET") {
            return answer("groups.list", () => list(named(state.groups, url)));
        }
        if (resource === "member-profile" && rest.length === 2 && method === "PATCH" && measured(id === userId ? "member_profile.update_own" : "member_profile.update_other")) {
            const body = await readBody(req);
            return answer(id === userId ? "member_profile.update_own" : "member_profile.update_other", () => ({ userId: id, workspaceId, weekStart: "MONDAY", workCapacity: "PT8H", workingDays: ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY"], userCustomFields: [], ...body }));
        }
        if (resource === "member-profile" && rest.length === 2 && method === "GET" && id === userId) {
            return answer("member_profile.get_own", () => ({ userId, workspaceId, name: FX.user.name, email: FX.user.email, imageUrl: "", weekStart: "MONDAY", workCapacity: "PT8H", workingDays: ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY"], hasPassword: true, removeProfileImage: false, userCustomFields: [], workspaceNumber: 1 }));
        }

        if (resource === "shared-reports" && rest.length === 1 && method === "POST") {
            const body = await readBody(req);
            return answer(
                "shared_report.create_own",
                () => {
                    const record = { id: nextId(), workspaceId, userId, name: body.name ?? "Mock report", isPublic: body.isPublic ?? false, visibleToUserGroups: [], visibleToUsers: [], fixedDate: false, type: body.type ?? "SUMMARY", filter: body.filter ?? {} };
                    state.sharedReports.push(record);
                    return record;
                },
                { errorBody: ROLE_ERRORS.sharing },
            );
        }
        if (resource === "shared-reports" && rest.length === 2 && method === "PUT" && measured("shared_report.update")) {
            const record = state.sharedReports.find((item) => item.id === id);
            if (!record) return unmeasured();
            const body = await readBody(req);
            return answer("shared_report.update", () => Object.assign(record, body, { id: record.id }), { errorBody: ROLE_ERRORS.sharing });
        }
        if (resource === "shared-reports" && rest.length === 2 && method === "DELETE" && state.sharedReports.some((item) => item.id === id)) {
            return answer("shared_report.delete_own", () => {
                state.sharedReports = state.sharedReports.filter((item) => item.id !== id);
            });
        }

        if (rest.length === 1 && method === "GET") {
            if (resource === "custom-fields") return answer("custom_fields.list", () => list(state.customFields));
            if (resource === "holidays") return answer("holidays.list", () => list(state.holidays));
            if (resource === "invoices") return answer("invoices.list", () => ({ body: { invoices: page(state.invoices, url), total: state.invoices.length }, headers: { "Last-Page": "true" } }));
            if (resource === "webhooks") return answer("webhooks.list", () => ({ webhooks: state.webhooks, workspaceWebhookCount: state.webhooks.length }));
            if (resource === "shared-reports") return answer("shared_reports.list", () => ({ reports: state.sharedReports, count: state.sharedReports.length }));
        }
        return unmeasured();
    }

    return { state, tasks, expenses, workspace, handle, info: { role, profile }, fixtures: { workspaceId, userId, ...FX } };
}
