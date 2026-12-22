import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
import { CLOCKIFY_WEBHOOK_EVENT_NAMES } from "@apet97/clockify115-sdk/webhook-events";
import scopeMap from "../spec/surface/addon-scopes.json" with { type: "json" };
import { createClockifyEmulator } from "./emulator.mjs";
import { emulatorRoles, rosterAssignment } from "./emulator-controls.mjs";
import { releaseDelivery } from "./emulator-webhooks.mjs";
import { assertNever, isoDuration } from "./entry-shapes.mjs";

const permissions = new Map(scopeMap.operations.map(({ operation, addonScope }) => [operation, addonScope]));
const regions = new Map([["eu", "euc1"], ["us", "use2"], ["uk", "euw2"], ["au", "apse2"]]);
const globalApi = "https://api.clockify.me";
const globalReports = "https://reports.api.clockify.me";
const developerApi = "https://developer.clockify.me";
const actionUrl = developerApi + "/tracker";
const webhookAgent = "Vert.x-WebClient/4.5.28";
const lifecycleAgent = "Apache-HttpClient/5.6.2 (Java/21.0.13.1)";
const regional = new Map([...regions.values()].map(prefix => [prefix, `https://${prefix}.clockify.me`]));
const serviceOrigins = new Set([globalApi, globalReports, developerApi, ...regional.values(), "https://auditlog-api.api.clockify.me"]);
const loopback = new Set(["127.0.0.1", "[::1]", "localhost"]);
const maxWebhooks = 20;
const maxComponents = 100;
const maxScopes = 100;
const maxLifecycle = 4;
const maxSettings = 1_000;
const maxCredentials = 10_000;
const maxPort = 65_535;
const maxDispatchTimeoutMs = 30_000;
const jwksPath = "/.well-known/jwks.json";
// Measured on developer.clockify.me (spec/evidence/recordings/addon-token.json): an installation token
// expires 3,153,600,000 seconds (100 years) after it is issued, a component (viewer) token 1,800 seconds.
const installationTtlSeconds = 3_153_600_000;
const viewerTtlSeconds = 1_800;
const maxTtlSeconds = 365 * 86_400;
const rsaBits = 2048;
const idBytes = 12;
const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
const header = encode({ alg: "RS256", typ: "JWT" });

function traceparent(seed) {
    const hash = createHash("sha256").update(seed).digest("hex");
    return "00-" + hash.slice(0, 32) + "-" + hash.slice(32, 48) + "-01";
}

function text(value, label) {
    if (typeof value !== "string" || !value.trim()) throw new TypeError(`Supply a nonempty ${label}.`);
    return value;
}

function list(value, limit, label) {
    if (!Array.isArray(value) || value.length > limit) throw new TypeError(`Supply at most ${limit} ${label}.`);
    return value;
}

function services(origin) {
    const global = origin === globalApi;
    return {
        backendUrl: origin + "/api/v1",
        reportsUrl: global ? globalReports + "/v1" : origin + "/report/v1",
        ptoUrl: global ? "https://pto.api.clockify.me" : origin + "/pto",
        locationsUrl: global ? "https://locations.api.clockify.me" : origin + "/locations",
        screenshotsUrl: global ? "https://screenshots.api.clockify.me" : origin + "/screenshots",
    };
}

// Clockify signs its API and report URLs, and the INSTALLED apiUrl, without /v1: measured on developer.clockify.me, and the
// official document shows the same for the global region. The emulator's own backendUrl stays the versioned base that
// callers append paths to.
function signedServices(urls) {
    const bare = url => url.replace(/\/v1$/, "");
    return { ...urls, backendUrl: bare(urls.backendUrl), reportsUrl: bare(urls.reportsUrl) };
}

function serviceOrigin(region, developer) {
    const prefix = regions.get(region) ?? region;
    if (developer && prefix !== "global" && prefix !== "developer") throw new TypeError("Choose developer or a region.");
    if (developer || prefix === "developer") return developerApi;
    if (prefix === "global") return globalApi;
    if (!regional.has(prefix)) throw new TypeError("Unknown Clockify region.");
    return regional.get(prefix);
}

const localHttp = url => url.protocol === "http:" && loopback.has(url.hostname);
function localServices({ serviceOrigin: origin, region, developer }) {
    const url = URL.canParse(origin) ? new URL(origin) : undefined;
    if (!url || !localHttp(url) || url.origin !== origin) throw new TypeError("Use a bare loopback HTTP serviceOrigin.");
    if (region !== undefined || developer !== undefined) throw new TypeError("Choose serviceOrigin or a region.");
    return origin;
}
function operationPath(url) {
    if (!serviceOrigins.has(url.origin) && !localHttp(url)) {
        throw new TypeError("Expected a Clockify HTTPS or loopback HTTP URL.");
    }
    return url.pathname.replace(/^\/(?:api\/|report\/)?v1\//, "/");
}

function receiver({ handler, addonUrl, manifest, dispatchTimeoutMs = maxDispatchTimeoutMs }) {
    if (!Number.isSafeInteger(dispatchTimeoutMs) || dispatchTimeoutMs < 1 || dispatchTimeoutMs > maxDispatchTimeoutMs) {
        throw new RangeError(`Use a dispatchTimeoutMs value between 1 and ${maxDispatchTimeoutMs}.`);
    }
    if (handler !== undefined && typeof handler !== "function") throw new TypeError("Supply a fetch handler.");
    const base = new URL(addonUrl ?? manifest.baseUrl ?? "https://addon.invalid");
    if (base.username || base.password || base.search || base.hash || !["http:", "https:"].includes(base.protocol) ||
        (addonUrl !== undefined && !localHttp(base))) {
        throw new TypeError("Use a loopback HTTP addonUrl without credentials, query or fragment.");
    }
    function url(path) {
        if (/^(?:[a-z][a-z\d+.-]*:|\/\/)|[\\#]/i.test(text(path, "add-on path"))) {
            throw new TypeError("Use a path relative to the add-on.");
        }
        return new URL(base.href.replace(/\/+$/, "") + "/" + path.replace(/^\/+/, ""));
    }
    async function dispatch(request) {
        if (!handler && addonUrl === undefined) throw new TypeError("Supply handler or addonUrl to dispatch a request.");
        const controller = new AbortController();
        const { signal } = controller;
        const error = new globalThis.DOMException("Add-on dispatch timed out.", "TimeoutError");
        const timeout = handler ? Promise.withResolvers() : undefined;
        const dispatchTimer = setTimeout(() => {
            controller.abort(error);
            timeout?.reject(error);
        }, dispatchTimeoutMs);
        try {
            if (!handler) return await fetch(request, { signal });
            const deliveryRequest = new Request(request, { signal });
            const delivery = Promise.resolve(handler(deliveryRequest)).then(result => {
                if (!(result instanceof Response)) throw new TypeError("The add-on must return a Response.");
                if (deliveryRequest.signal.aborted) {
                    releaseDelivery(result);
                    throw deliveryRequest.signal.reason;
                }
                return result;
            });
            return await Promise.race([delivery, timeout.promise]);
        } finally {
            clearTimeout(dispatchTimer);
        }
    }
    function post(path, body, headers) {
        return dispatch(new Request(url(path), {
            method: "POST", redirect: "error", body, headers: { "content-type": "application/json", ...headers },
        }));
    }
    return { url, dispatch, post };
}

// Measured (spec/evidence/recordings/addon-user-tokens.json): a user token names the owner and the admin; a team manager and a
// member are both REGULAR_USER. A project manager was not measured: REGULAR_USER is inferred for that role.
const roleClaims = { owner: "OWNER", admin: "ADMIN" };
const elevated = role => role === "owner" || role === "admin";
const plain = role => role === "team_manager" || role === "member";
// The callers whose user token was recorded on webhooks.list, the only operation closed to add-ons that was tried with one.
const triedWebhooks = role => elevated(role) || role === "member";
const answer = (status, code, message) => ({ status, body: { code, message } });
const denied = answer(403, 501, "Access Denied");
const invalidToken = answer(401, 4017, "Token is not valid");
const exchangePath = /^\/(api\/)?addon\/user\/([^/]+)\/token$/;

function signer(context, seconds, ttlOf) {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: rsaBits });
    const credentials = new Map();
    /** `bearer` says who a request with this token acts as; the claims hold no exact role. */
    function jwt(kind, claims, bearer) {
        const iat = seconds();
        const exp = iat + ttlOf(kind);
        const input = header + "." + encode({ ...context(), iat, exp, jti: randomUUID(), ...claims });
        const token = input + "." + sign("RSA-SHA256", Buffer.from(input), privateKey).toString("base64url");
        switch (kind) {
            case "signature": return token;
            case "viewer":
            case "installation":
                if (credentials.size >= maxCredentials) {
                    for (const [key, record] of credentials) if (record.exp <= iat) credentials.delete(key);
                    if (credentials.size >= maxCredentials) throw new RangeError("Too many active credentials.");
                }
                credentials.set(token, { kind, exp, bearer });
                return token;
            default: return assertNever(kind);
        }
    }
    return {
        jwt, publicKeyPem: publicKey.export({ format: "pem", type: "spki" }),
        jwks: { keys: [{ ...publicKey.export({ format: "jwk" }), use: "sig", alg: "RS256" }] },
        /** The kind and the bearer of a valid installation or user token. */
        read(token) {
            const credential = credentials.get(token);
            return credential?.exp > seconds() ? credential : undefined;
        },
        revoke: () => credentials.clear(),
    };
}

function scopeRefusal(operation, scopes, addonId) {
    const rule = permissions.get(operation);
    if (!rule) return;
    switch (rule.status) {
        case "unreachable": return "API is not accessible.";
        case "documented":
        case "recorded":
            if (!scopes.has(rule.scope)) return `Addon with id ${addonId} does not have permission ${rule.scope}.`;
            return;
        case "unverified": return;
        default: return assertNever(rule.status);
    }
}

const events = {
    "clients.create": "NEW_CLIENT", "clients.update": "CLIENT_UPDATED", "clients.delete": "CLIENT_DELETED",
    "projects.create": "NEW_PROJECT", "projects.update": "PROJECT_UPDATED", "projects.delete": "PROJECT_DELETED",
    "projects.updateTemplate": "PROJECT_UPDATED", "projects.setMembers": "PROJECT_UPDATED",
    "projects.updateMemberships": "PROJECT_UPDATED", "projects.updateUserHourlyRate": "BILLABLE_RATE_UPDATED",
    "projects.updateUserCostRate": "COST_RATE_UPDATED",
    "tags.create": "NEW_TAG", "tags.update": "TAG_UPDATED", "tags.delete": "TAG_DELETED",
    "tasks.create": "NEW_TASK", "tasks.update": "TASK_UPDATED", "tasks.delete": "TASK_DELETED",
    "timeEntries.create": "NEW_TIME_ENTRY", "timeEntries.createForUser": "NEW_TIME_ENTRY",
    "timeEntries.duplicate": "NEW_TIME_ENTRY", "timeEntries.update": "TIME_ENTRY_UPDATED",
    "timeEntries.startTimer": "TIME_ENTRY_UPDATED", "timeEntries.updateForUser": "TIMER_STOPPED",
    "timeEntries.delete": "TIME_ENTRY_DELETED", "timeEntries.deleteMany": "TIME_ENTRY_DELETED",
    "userGroups.create": "USER_GROUP_CREATED", "userGroups.update": "USER_GROUP_UPDATED", "userGroups.delete": "USER_GROUP_DELETED",
    "expenses.create": "EXPENSE_CREATED", "expenses.update": "EXPENSE_UPDATED", "expenses.delete": "EXPENSE_DELETED",
    "scheduling.createRecurring": "ASSIGNMENT_CREATED", "scheduling.copy": "ASSIGNMENT_CREATED",
    "scheduling.updateRecurring": "ASSIGNMENT_UPDATED", "scheduling.deleteRecurring": "ASSIGNMENT_DELETED",
    "invoices.create": "NEW_INVOICE", "invoices.update": "INVOICE_UPDATED",
    "memberProfiles.update": "USER_UPDATED", "users.updateUserCustomFieldValue": "USER_UPDATED",
    "scheduling.publish": "ASSIGNMENT_PUBLISHED", "balances.update": "BALANCE_UPDATED",
    "timeOff.submit": "TIME_OFF_REQUESTED", "timeOff.submitForUser": "TIME_OFF_REQUESTED",
    "timeOff.withdraw": "TIME_OFF_REQUEST_WITHDRAWN",
    // Changes below come from act(): Clockify's app makes them, or the twin does not model their REST reply.
    "timeOff.changeTimeOffRequestStatus": "TIME_OFF_REQUEST_APPROVED", "timeOff.update": "TIME_OFF_REQUEST_UPDATED",
    "timeOff.start": "TIME_OFF_REQUEST_STARTED",
    "approvals.submit": "NEW_APPROVAL_REQUEST", "approvals.updateStatus": "APPROVAL_REQUEST_STATUS_UPDATED",
    "workspaces.addUser": "USERS_INVITED_TO_WORKSPACE", "workspaces.addLimitedUsers": "LIMITED_USERS_ADDED_TO_WORKSPACE",
    "workspaces.joinUser": "USER_JOINED_WORKSPACE", "workspaces.updateUserStatus": "USER_ACTIVATED_ON_WORKSPACE",
    "workspaces.removeMember": "USER_DELETED_FROM_WORKSPACE", "workspaces.changeUserEmail": "USER_EMAIL_CHANGED",
    "timeEntries.restore": "TIME_ENTRY_RESTORED", "timeEntries.split": "TIME_ENTRY_SPLIT", "expenses.restore": "EXPENSE_RESTORED",
};

/** The changes act() makes, each as a workspace user makes it in Clockify. */
export const ADDON_EMULATOR_CHANGES = Object.freeze([
    "approvals.submit", "approvals.updateStatus", "timeOff.changeTimeOffRequestStatus", "timeOff.update", "timeOff.start",
    "workspaces.addUser", "workspaces.addLimitedUsers", "workspaces.joinUser", "workspaces.updateUserStatus",
    "workspaces.removeMember", "workspaces.changeUserEmail", "timeEntries.restore", "timeEntries.split", "expenses.restore",
]);

// Payload builders. Shapes follow the live deliveries recorded on 2026-12-20 under
// spec/evidence/webhook-deliveries where one exists; the rest follow the SDK webhook codecs.
// Recorded user and invoice deliveries carry no workspaceId: the signed token names the workspace.

/** A user as recorded for USER_ACTIVATED_ON_WORKSPACE and USER_DEACTIVATED_ON_WORKSPACE. */
function userPayload(user) {
    return { id: user.id, email: user.email ?? "", name: user.name ?? "", profilePicture: user.profilePicture ?? "",
        settings: structuredClone(user.settings ?? {}) };
}
const findUser = (local, id) => local.state.users.find(user => user.id === id) ?? { id };
const zoneOf = user => user?.settings?.timeZone ?? "UTC";

/** An approval request as recorded for NEW_APPROVAL_REQUEST and APPROVAL_REQUEST_STATUS_UPDATED. */
function approvalPayload(local, row) {
    const creator = findUser(local, row.owner.userId);
    const { start, end } = row.dateRange;
    const entries = local.state.entries.filter(entry => entry.userId === row.owner.userId &&
        entry.timeInterval?.start >= start && entry.timeInterval?.start <= end);
    return {
        id: row.id, workspaceId: local.workspaceId, dateRange: row.dateRange, owner: row.owner,
        status: { currentApprovalLevel: 1, ...row.status }, statuses: [], type: "TIMESHEET_AND_EXPENSE",
        creator: { userId: creator.id, userTimeZone: zoneOf(creator), userName: creator.name ?? "", userEmail: creator.email ?? "" },
        timeEntries: entries.map(entry => ({ id: entry.id, projectId: entry.projectId ?? null })), expenses: [],
        timeViewMode: "TIME_SENSITIVE_VIEW", approvalHistories: [],
    };
}

/** A time-off request as recorded for TIME_OFF_REQUESTED, _APPROVED, _REJECTED and _WITHDRAWN. */
function timeOffPayload(local, row) {
    const user = findUser(local, row.userId);
    const requester = findUser(local, row.requesterUserId ?? row.userId);
    const { start, end } = row.timeOffPeriod?.period ?? {};
    const status = row.status ?? {};
    // Recorded: every administrator receives the request.
    const recipients = local.state.users.filter(item => item.status === "ACTIVE" &&
        item.roles?.some(binding => ["OWNER", "WORKSPACE_ADMIN"].includes(binding?.role))).map(item => item.id);
    return {
        id: row.id, workspaceId: local.workspaceId, policyId: row.policyId, userId: row.userId,
        requesterUserId: requester.id, timeZone: zoneOf(user),
        timeOffPeriod: { period: { start, end: end ?? start }, halfDay: row.timeOffPeriod?.halfDay ?? false,
            halfDayPeriod: row.timeOffPeriod?.halfDayPeriod ?? "NOT_DEFINED", halfDayHours: row.timeOffPeriod?.halfDayHours ?? null },
        status: { statusType: status.statusType ?? "PENDING", changedByUserId: status.changedByUserId ?? null,
            changedByUserName: status.changedByUserName ?? requester.name ?? null, changedForUserName: user.name ?? null,
            changedAt: status.changedAt ?? null, changedAtTimeZone: status.changedAt ? zoneOf(requester) : null,
            note: status.note ?? null },
        note: row.note ?? "", createdAt: row.createdAt ?? new Date(local.now()).toISOString(), excludeDays: [],
        balanceDiff: row.balanceDiff ?? 0, negativeBalanceUsed: 0, balanceValueAtRequest: row.balanceValueAtRequest ?? 0,
        recipientsCount: Object.fromEntries(recipients.map(id => [id, 1])), recipients,
        updatedAt: row.updatedAt ?? null, updatedBy: row.updatedBy ?? null,
    };
}

function ratePayload(local, params, project, change) {
    const member = params.userId && project.memberships.find(row => row.userId === params.userId);
    const { id, code } = local.workspace.currencies?.find(currency => currency.isDefault) ?? { id: "", code: "" };
    const rates = member || project;
    return {
        workspaceId: local.workspaceId, rateChangeSource: member ? "PROJECT_MEMBER" : "PROJECT",
        currency: { id, code }, amount: change.amount, since: change.since ?? new Date(local.now()).toISOString(),
        modifiedEntity: {
            userId: params.userId ?? local.userId, targetId: project.id,
            membershipType: "PROJECT", membershipStatus: member?.membershipStatus ?? "ACTIVE",
            sourceType: "PRODUCTION", membershipTypeOrDefault: "PROJECT",
            hourlyRate: { amount: rates.hourlyRate?.amount ?? 0 }, costRate: { amount: rates.costRate?.amount ?? 0 },
        },
    };
}

/** The zone fields recorded on entry deliveries: offsets in seconds (0 for the recorded UTC user) and local times. */
function zoned(start, end, timeZone) {
    const at = iso => {
        if (!iso) return { offset: null, local: null };
        const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone, hourCycle: "h23", year: "numeric",
            month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
            .formatToParts(new Date(iso)).map(part => [part.type, part.value]));
        const local = `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
        return { offset: Math.round((Date.parse(local + "Z") - Date.parse(iso)) / 1000), local };
    };
    const from = at(start), to = at(end);
    return { timeZone, offsetStart: from.offset, offsetEnd: to.offset, zonedStart: from.local, zonedEnd: to.local };
}

function entryPayload(local, row) {
    const amount = rate => typeof rate === "number" ? rate : rate?.amount ?? null;
    const { start, end = null, duration = null } = row.timeInterval;
    const { tagIds, taskId, ...entry } = row;
    const project = local.state.projects.find(item => item.id === row.projectId);
    const user = local.state.users.find(item => item.id === row.userId);
    // Approval fields come from the stored entry: an update reply's UNSUBMITTED is not a stored status.
    const stored = local.state.entries.find(item => item.id === row.id) ?? row;
    return {
        ...entry, description: row.description ?? null, projectId: row.projectId ?? null, billable: row.billable ?? false,
        isLocked: row.isLocked ?? false, timeInterval: { start, end, duration, ...zoned(start, end, zoneOf(user)) },
        hourlyRate: amount(row.hourlyRate), costRate: amount(row.costRate),
        customFieldValues: (row.customFieldValues ?? []).map(field => ({ ...field, value: field.value ?? null })),
        type: row.type ?? "REGULAR", kioskId: row.kioskId ?? null, approvalStatus: stored.approvalStatus ?? null,
        detailedApprovalStatus: stored.detailedApprovalStatus ?? null, projectCurrency: null, currentApprovalLevel: null,
        currentlyRunning: end === null, ...(tagIds?.length && { tagIds }), ...(taskId && { taskId }),
        project: project ? { ...project, workspaceId: local.workspaceId } : null,
        task: local.state.tasks.find(item => item.id === taskId) ?? null,
        user: user ? { id: user.id, name: user.name, status: user.status, hourlyRate: null, costRate: null } : null,
        tags: local.state.tags.filter(tag => tagIds?.includes(tag.id)),
    };
}

function eventPayload(local, event, { action, params }, row, body) {
    if (action.startsWith("timeEntries.")) return entryPayload(local, row);
    if (action.startsWith("approvals.")) return approvalPayload(local, row);
    if (action.startsWith("timeOff.")) return timeOffPayload(local, row);
    if (event === "BALANCE_UPDATED") {
        // Recorded: updatedBy names the user, and value is the signed change with its unit, such as "+5d".
        const policy = local.state.policies.find(item => item.id === params.policyId);
        const value = Number(body.value ?? 0);
        return { id: randomBytes(idBytes).toString("hex"), workspaceId: local.workspaceId, userId: row.userId,
            updatedBy: findUser(local, local.userId).name ?? "",
            value: (value < 0 ? "" : "+") + value + (policy?.timeUnit === "HOURS" ? "h" : "d"), note: body.note ?? "" };
    }
    if (event === "USERS_INVITED_TO_WORKSPACE") {
        return { workspaceId: local.workspaceId, inviter: userPayload(findUser(local, local.userId)), invitedUserEmails: row.map(user => user.email) };
    }
    if (event === "LIMITED_USERS_ADDED_TO_WORKSPACE") {
        return { workspaceId: local.workspaceId, inviter: userPayload(findUser(local, local.userId)), invitedUserNames: row.map(user => user.name) };
    }
    if (action.startsWith("workspaces.")) {
        return event === "USER_EMAIL_CHANGED" ? { ...userPayload(row), oldEmail: row.oldEmail } : userPayload(row);
    }
    if (event === "BILLABLE_RATE_UPDATED") return ratePayload(local, params, row, body.hourlyRate ?? body);
    if (event === "COST_RATE_UPDATED") return ratePayload(local, params, row, body.costRate ?? body);
    if (action.startsWith("projects.")) {
        const client = local.state.clients.find(item => item.id === row.clientId);
        return {
            color: "#03A9F4", estimate: { estimate: "PT0S", type: "AUTO" }, duration: "PT0S", clientName: client?.name ?? "",
            note: "", timeEstimate: { estimate: "PT0S", type: "AUTO", resetOption: null, active: false, includeNonBillable: true },
            budgetEstimate: null, estimateReset: null, currency: null, sourceType: null, template: false, tasks: [],
            client: client ? { ...client, sourceType: "PRODUCTION" } : null,
            ...row, hourlyRate: row.hourlyRate ?? undefined,
            memberships: (row.memberships ?? []).map(member => ({ ...member, targetId: row.id, membershipType: "PROJECT",
                sourceType: "PRODUCTION", membershipTypeOrDefault: "PROJECT" })),
        };
    }
    // Seen live on 2026-12-20: NEW_TASK, TASK_UPDATED and TASK_DELETED deliveries carry the workspace ID.
    if (action.startsWith("tasks.")) {
        return { assigneeIds: [], assigneeId: null, userGroupIds: [], estimate: "PT0S", budgetEstimate: 0, billable: true,
            hourlyRate: null, costRate: null, progress: null, sourceType: "PRODUCTION", duration: "PT0S",
            ...row, workspaceId: local.workspaceId };
    }
    if (action.startsWith("clients.")) {
        const currencyCode = local.workspace.currencies?.find(item => item.id === row.currencyId)?.code ?? null;
        return { email: null, ccEmails: null, address: null, note: null, sourceType: "PRODUCTION", currencyCode, ...row };
    }
    if (action.startsWith("scheduling.")) {
        return { taskId: null, taskName: null, startTime: null, note: null, excludeDays: [], includeNonWorkingDays: false,
            published: false, billable: true, recurring: null, billableAmountPerDay: null, costAmountPerDay: null, publishedBy: null,
            ...row, workspaceId: local.workspaceId };
    }
    if (action.startsWith("expenses.")) {
        const { locked: _locked, isLocked: _isLocked, ...expense } = row;
        return { ...expense, taskId: row.taskId ?? null, projectId: row.projectId ?? "", fileId: row.fileId ?? "",
            fileUrl: row.fileUrl ?? "", total: row.total ?? row.quantity };
    }
    if (action.startsWith("invoices.")) {
        const invoice = local.state.invoices.find(item => item.id === row.id);
        const pick = ["id", "number", "status", "issuedDate", "dueDate", "currency", "clientId", "userId", "items"];
        return {
            ...Object.fromEntries(pick.map(key => [key, invoice[key]])), status: invoice.status ?? "UNSENT",
            items: invoice.items ?? [], subtotal: 0, discount: 0, tax: 0, tax2: 0, discountPercent: 0, taxPercent: 0,
            tax2Percent: 0, discountAmount: 0, taxAmount: 0, tax2Amount: 0, amount: invoice.amount ?? 0,
            subject: invoice.subject ?? "", note: invoice.note ?? "", visibleZeroFields: [], companyId: null,
            recurringSettingsId: null, recurringStatus: null, ccEmails: null, sourceType: null,
        };
    }
    if (event === "USER_UPDATED") return userPayload(findUser(local, params.userId));
    if (action.startsWith("userGroups.")) return { ...row, workspaceId: local.workspaceId, teamManagers: row.teamManagers ?? [] };
    return row;
}

const published = (row, { start, end } = {}) =>
    Date.parse(row.period?.start) <= Date.parse(end) && Date.parse(row.period?.end) >= Date.parse(start);

function notifications(local, hooks, route, response, body) {
    const { action } = route;
    if (!hooks.length || !events[action]) return [];
    const names = [events[action]];
    if (names[0] === "NEW_TIME_ENTRY" && response?.timeInterval?.end === null) names[0] = "NEW_TIMER_STARTED";
    if (action === "timeOff.changeTimeOffRequestStatus" && body?.status === "REJECTED") names[0] = "TIME_OFF_REQUEST_REJECTED";
    if (action === "workspaces.updateUserStatus" && body?.status === "INACTIVE") names[0] = "USER_DEACTIVATED_ON_WORKSPACE";
    if (action === "projects.update") {
        if (body.hourlyRate) names.push("BILLABLE_RATE_UPDATED");
        if (body.costRate) names.push("COST_RATE_UPDATED");
    }
    const targets = hooks.filter(hook => names.includes(hook.event));
    if (!targets.length) return [];
    const rows = action === "balances.update" ? (body?.userIds ?? []).map(userId => ({ userId })) :
        action === "scheduling.publish" ? local.state.assignments.filter(row => row.published && published(row, body)) :
        Array.isArray(response) && !action.startsWith("workspaces.add") ? response : [response];
    return rows.flatMap(row => targets.map(hook => ({
        hook, payload: JSON.stringify(eventPayload(local, hook.event, route, row, body)),
    })));
}

/** Sign Clockify requests and connect a local add-on to one isolated workspace. */
export function emulateAddon(options) {
    const { manifest, region = "global", developer = false, issuer = "clockify", tokenTtlSeconds,
        addonId = randomBytes(idBytes).toString("hex") } = options;
    const key = text(manifest?.key, "manifest key");
    text(addonId, "add-on ID");
    text(issuer, "issuer");
    if (tokenTtlSeconds !== undefined &&
        (!Number.isSafeInteger(tokenTtlSeconds) || tokenTtlSeconds < 0 || tokenTtlSeconds > maxTtlSeconds)) {
        throw new RangeError(`Use a tokenTtlSeconds value between 0 and ${maxTtlSeconds}.`);
    }
    const scopes = new Set(list(manifest.scopes ?? [], maxScopes, "scopes").map(scope => text(scope, "scope")));
    const lifecycle = new Map(list(manifest.lifecycle ?? [], maxLifecycle, "lifecycle hooks").map(({ type, path }) => [type, path]));
    const component = list(manifest.components ?? [], maxComponents, "components")[0]?.path ?? "/";
    const receiverApi = receiver(options);
    const registrations = list(manifest.webhooks ?? [], maxWebhooks, "webhooks").map(({ event, path }) => {
        receiverApi.url(path);
        if (!CLOCKIFY_WEBHOOK_EVENT_NAMES.includes(event)) throw new TypeError("Unknown webhook event.");
        return { event, path };
    });
    let urls = services(options.serviceOrigin === undefined ? serviceOrigin(region, developer) : localServices(options));
    let commit, holderOf;
    const trash = new Map();
    const local = createClockifyEmulator({ ...options, region: "global", tokenType: "apiKey" }, {
        operationPath, refusal, installationRefusal, exchange, send,
        installation: token => tokens.read(token)?.kind === "installation",
        bearer: token => tokens.read(token)?.bearer,
        notifications: (...args) => notifications(local, ...args),
        connect(deliver, holder) {
            commit = deliver;
            holderOf = holder;
        },
        snapshot({ action, params }) {
            const row = action === "timeEntries.delete" ? local.state.entries.find(item => item.id === params.timeEntryId) :
                action === "expenses.delete" ? local.state.expenses.find(item => item.id === params.expenseId) : undefined;
            // Clockify keeps a deleted entry or expense where the user can restore it.
            if (row) trash.set(row.id, structuredClone(row));
            return row;
        },
        discovery: path => path === jwksPath ? Response.json(tokens.jwks) : undefined,
        get subscriptions() { return status === "ACTIVE" ? installation.hooks : []; },
    });
    const { workspaceId, userId } = local;
    const ids = { workspaceId, addonId };
    const epoch = local.now();
    const seconds = () => Math.floor((Date.now() + local.now() - epoch) / 1000);
    const ttlOf = kind => tokenTtlSeconds ?? (kind === "installation" ? installationTtlSeconds : viewerTtlSeconds);
    const tokens = signer(() => ({ ...ids, iss: issuer, sub: key, type: "addon" }), seconds, ttlOf);
    // The installation token names the add-on's own user, not the person who installed it (measured).
    const addonUserId = randomBytes(idBytes).toString("hex");
    // A request with it acts as the workspace owner all the same (measured, addon-user-tokens.json). The owner had also
    // installed that add-on, so the recording does not tell the owner from the person who installs.
    const installationToken = () => tokens.jwt("installation", { ...signedServices(urls), user: addonUserId }, { role: "owner" });
    function issueInstallation() {
        const paths = new Map();
        const hooks = registrations.map(({ event, path }) => {
            if (!paths.has(path)) paths.set(path, { path, webhookType: "ADDON", authToken: tokens.jwt("signature") });
            return { kind: "addon", id: randomUUID(), event, path };
        });
        return { authToken: installationToken(), paths, hooks };
    }
    let installation = issueInstallation();
    let status = "ACTIVE";

    function refusal(token, action, { query }) {
        if (token === null) return;
        const credential = tokens.read(token);
        if (!credential) return invalidToken;
        const { kind, bearer } = credential;
        if (bearer.addonUser && action !== "users.getCurrentUser") {
            return { reason: "Only the current user was read with a user token of the add-on's own user." };
        }
        const message = scopeRefusal(action, scopes, ids.addonId);
        if (message && kind === "viewer") {
            if (permissions.get(action).status !== "unreachable") {
                return { reason: "The manifest lacks the scope " + permissions.get(action).scope +
                    ". Clockify refuses the installation token for that, and no recording shows its answer to a user token.",
                parameter: "header.X-Addon-Token" };
            }
            if (action !== "webhooks.list" || !triedWebhooks(bearer.role)) {
                return { reason: "Clockify closes this operation to add-ons. No recording shows its answer to the user token of a " +
                    bearer.role + ".", parameter: "role" };
            }
            // Recorded: a person without the right is refused before the add-on.
            if (!elevated(bearer.role)) return denied;
        }
        if (message) return answer(401, 401, message);
        // Without a user, an add-on token asks for everybody's expenses, and that needs an administrator.
        if (action === "expenses.list" && !elevated(bearer.role) && query["user-id"] === undefined) {
            return plain(bearer.role) ? denied :
                { reason: "No recording shows the expense list with the user token of a " + bearer.role + ".", parameter: "role" };
        }
        if (kind === "installation" && (action === "sharedReports.list" || action === "sharedReports.create")) {
            return answer(403, 403, "You don't have a permission for that action");
        }
    }

    /** The recorded refusals of the installation token where the twin holds no answer for an API key either. */
    function installationRefusal(token, { action, params }, body) {
        if (tokens.read(token)?.kind !== "installation") return;
        const sent = Object.keys(body ?? {}).sort().join();
        const unknown = (rows, id) => /^[0-9a-f]{24}$/.test(id) && !rows.some(row => row.id === id);
        switch (action) {
            case "timeEntries.updateForUser":
                if (params.userId !== addonUserId || sent !== "end" || Number.isNaN(Date.parse(body.end))) return;
                return answer(404, 404, `Currently running time entry doesn't exist on workspace ${workspaceId} for user ${addonUserId}.`);
            case "approvals.updateStatus":
                if (sent !== "state" || body.state !== "APPROVED" || !unknown(local.state.approvals, params.approvalRequestId)) return;
                return { status: 404, body: null };
            case "timeOff.submit": {
                const { start, end } = body?.timeOffPeriod?.period ?? {};
                if (sent !== "note,timeOffPeriod" || Number.isNaN(Date.parse(start) + Date.parse(end)) || !unknown(local.state.policies, params.policyId)) return;
                return denied;
            }
            default: return;
        }
    }

    /** POST {backendUrl}/addon/user/{userId}/token: turns the installation token into the user token of one person. */
    function exchange({ method, path }, headers) {
        const [match, unversioned, id] = method === "POST" && exchangePath.exec(path) || [];
        if (!match) return;
        if (!unversioned) return answer(404, 3000, `No static resource v1/addon/user/${id}/token.`);
        const token = headers.get("X-Addon-Token");
        const apiKey = headers.get("X-Api-Key");
        if (token !== null && apiKey !== null) {
            return { reason: "No recording shows this exchange with two credentials, an add-on token and an API key.", parameter: "header.X-Api-Key" };
        }
        if (token === null && apiKey === null) return answer(401, 1000, "Multiple or none auth tokens present");
        if (token === null) return denied;
        const caller = tokens.read(token)?.bearer;
        if (!caller) return invalidToken;
        if (caller.addonUser || !(elevated(caller.role) || plain(caller.role))) {
            return { reason: "No recording shows this exchange with the user token of " + (caller.addonUser ? "the add-on's own user." : "a " + caller.role + ".") };
        }
        if (!elevated(caller.role)) return denied;
        if (id === addonUserId) {
            return { status: 200, text: tokens.jwt("viewer", { ...signedServices(urls), user: id, workspaceRole: "REGULAR_USER" },
                { role: "owner", addonUser: true }) };
        }
        if (!local.state.users.some(user => user.id === id)) {
            // Recorded for a lower-case hexadecimal ID that nobody has, and for an ID of another length.
            if (/^[0-9a-f]{24}$/.test(id)) return answer(400, 501, "User doesn't belong to Workspace");
            return id.length === 24 ? { reason: "No recording shows this exchange for an ID of 24 characters that is not lower-case hexadecimal." } :
                answer(400, 501, "state should be: hexString has 24 characters");
        }
        if (!roleOf(id)) return { reason: "No recording shows this exchange for a person who is not an active member with one known role." };
        return { status: 200, text: viewerToken({ user: id }) };
    }

    function lifecycleMessage(type, data) {
        switch (type) {
            case "INSTALLED":
                return {
                    asUser: userId, addonUserId, apiUrl: signedServices(urls).backendUrl,
                    authToken: installation.authToken, webhooks: [...installation.paths.values()],
                };
            case "DELETED": return { asUser: userId };
            case "STATUS_CHANGED":
                if (!["ACTIVE", "INACTIVE"].includes(data.status)) throw new TypeError("Supply ACTIVE or INACTIVE.");
                return { status: data.status };
            case "SETTINGS_UPDATED": {
                const settings = list(data.settings, maxSettings, "settings").map(({ id, name, value }) => {
                    if (value === undefined) throw new TypeError("Supply a setting value.");
                    return { id: text(id, "setting ID"), name: text(name, "setting name"), value };
                });
                return { settings };
            }
            default: return assertNever(type);
        }
    }

    function nextStatus(current, type, payload) {
        switch (type) {
            case "SETTINGS_UPDATED": return current;
            case "STATUS_CHANGED": return current === "DELETED" ? current : payload.status;
            case "INSTALLED": return tokens.read(payload.authToken)?.kind === "installation" ? "ACTIVE" : current;
            case "DELETED": return "DELETED";
            default: return assertNever(type);
        }
    }

    async function sendLifecycle(type, data = {}) {
        if (type === "INSTALLED" && (status === "DELETED" || !tokens.read(installation.authToken))) {
            // Measured 2026-12-20: a reinstall after uninstall gets a new addonId (the only per-install ID in the
            // INSTALLED body and token); the add-on's own user and sub stay.
            if (status === "DELETED") ids.addonId = randomBytes(idBytes).toString("hex");
            installation = issueInstallation();
        }
        const target = installation;
        const payload = lifecycleMessage(type, data);
        const path = lifecycle.get(type) ?? "/lifecycle/" + type.toLowerCase().replaceAll("_", "-");
        const signature = tokens.jwt("signature");
        const result = await receiverApi.post(path, JSON.stringify({ ...ids, ...payload }), {
            traceparent: traceparent(signature), "user-agent": lifecycleAgent, "x-addon-lifecycle-token": signature,
        });
        if (result.ok && target === installation) {
            const next = nextStatus(status, type, payload);
            if (next !== status) status = next;
            if (type === "DELETED") tokens.revoke();
        }
        return result;
    }

    // The owner's component token on developer.clockify.me carried no timezone claim (measured 2026-12-20), so the
    // twin signs one only when a caller asks for it; the workspace time zone stays in the caller's profile.
    function viewerToken({ theme = "DEFAULT", language = "EN", timezone, ...viewer } = {}) {
        const { user, role } = viewerOf(viewer);
        return tokens.jwt("viewer", { ...signedServices(urls), user, workspaceRole: roleClaims[role] ?? "REGULAR_USER", theme, language,
            ...(timezone !== undefined && { timezone }) }, { user, role });
    }

    const roleOf = id => {
        const held = rosterAssignment(local.state.users, id, workspaceId);
        return held?.named || id === userId ? held?.role : undefined;
    };

    /** The person who looks at the page: the named user, a holder of the named role, or the emulator's user. */
    function viewerOf({ user, role }) {
        if (role !== undefined && !emulatorRoles.includes(role)) throw new TypeError("Unknown emulator role.");
        const id = user ?? (role === undefined ? userId : holderOf(role));
        if (!local.state.users.some(member => member.id === id)) throw new TypeError("The viewer is not a workspace member.");
        const held = roleOf(id);
        if (!held) {
            throw new TypeError(`User ${id} is not an active member with one known role. Seed the person with a name, status: "ACTIVE" ` +
                `and the role, for example roles: [] for a member or roles: [{ role: "WORKSPACE_ADMIN" }] for an admin.`);
        }
        if (role !== undefined && role !== held) {
            throw new TypeError(`User ${id} holds the role ${held}, not ${role}. Give user or role, or give that user the role in the seed.`);
        }
        return { user: id, role: held };
    }

    function sendComponent(path = component, options) {
        const url = receiverApi.url(path);
        url.searchParams.set("auth_token", viewerToken(options));
        return receiverApi.dispatch(new Request(url, { redirect: "error" }));
    }

    function sendFromComponent(path, { method = "GET", body, ...options } = {}) {
        if (method !== "GET" && method !== "POST") throw new TypeError("Use GET or POST.");
        if (method === "GET" && body !== undefined) throw new TypeError("Send a body only with POST.");
        const url = receiverApi.url(path);
        const post = method === "POST";
        return receiverApi.dispatch(new Request(url, {
            method, redirect: "error", body: post ? JSON.stringify(body ?? {}) : undefined, headers: {
                "sec-fetch-site": "same-origin", "x-addon-token": viewerToken(options),
                ...(post && { origin: url.origin, "content-type": "application/json" }),
            },
        }));
    }

    function send(hook, body, id) {
        const key = text(id, "idempotency key");
        return receiverApi.post(hook.path, body, {
            "action-url": actionUrl, "clockify-signature": installation.paths.get(hook.path).authToken,
            "clockify-webhook-event-type": hook.event, "idempotency-key": key, traceparent: traceparent(key),
            "user-agent": webhookAgent,
        });
    }

    async function sendWebhook(event, payload, { path, idempotencyKey = randomUUID() } = {}) {
        const matches = installation.hooks.filter(hook => hook.event === event && (path === undefined || hook.path === path));
        if (matches.length !== 1) throw new TypeError("Select one manifest webhook by event and path.");
        return send(matches[0], JSON.stringify(payload), idempotencyKey);
    }

    /** Make a change as the workspace user does in Clockify's app, then deliver the webhooks it causes. */
    async function act(change, input = {}) {
        if (!ADDON_EMULATOR_CHANGES.includes(change)) throw new TypeError(`Choose a change: ${ADDON_EMULATOR_CHANGES.join(", ")}.`);
        const { state } = local;
        const at = new Date(local.now()).toISOString();
        const known = (row, what) => {
            if (!row) throw new TypeError(`Unknown ${what}.`);
            return row;
        };
        const member = id => known(state.users.find(user => user.id === id), "user");
        const caller = member(userId);
        const newId = () => randomBytes(idBytes).toString("hex");
        const one = (value, allowed, what) => {
            if (!allowed.includes(value)) throw new TypeError(`Supply ${what}: ${allowed.join(" or ")}.`);
            return value;
        };
        let row;
        switch (change) {
            case "approvals.submit": {
                const owner = member(input.userId ?? userId);
                const start = new Date(input.start ?? local.now());
                start.setUTCHours(0, 0, 0, 0);
                start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7));
                const end = new Date(start.getTime() + 7 * 86_400_000 - 1000);
                row = { id: newId(), workspaceId, dateRange: { start: start.toISOString().replace(".000Z", "Z"), end: end.toISOString().replace(".000Z", "Z") },
                    owner: { userId: owner.id, userName: owner.name ?? "", timeZone: owner.settings?.timeZone ?? "UTC",
                        startOfWeek: owner.settings?.weekStart ?? "MONDAY" },
                    status: { state: "PENDING", updatedBy: userId, updatedByUserName: caller.name ?? "", updatedAt: at,
                        updatedAtTimeZone: null, note: "", currentApprovalLevel: 1 } };
                state.approvals.push(row);
                break;
            }
            case "approvals.updateStatus":
                row = known(state.approvals.find(item => item.id === input.approvalRequestId), "approval request");
                row.status = { state: one(input.state, ["APPROVED", "REJECTED", "WITHDRAWN_APPROVAL"], "a state"), updatedBy: userId,
                    updatedByUserName: caller.name ?? "", updatedAt: at, updatedAtTimeZone: caller.settings?.timeZone ?? "UTC",
                    note: input.note ?? null, currentApprovalLevel: 1 };
                break;
            case "timeOff.changeTimeOffRequestStatus":
            case "timeOff.update":
            case "timeOff.start":
                row = known(state.timeOffRequests.find(item => item.id === input.requestId), "time-off request");
                if (change === "timeOff.update") {
                    if (input.note !== undefined) row.note = String(input.note);
                    Object.assign(row, { updatedAt: at, updatedBy: userId });
                    if (input.period) row.timeOffPeriod = { ...row.timeOffPeriod, period: { ...input.period } };
                } else if (change === "timeOff.start") {
                    if (row.status?.statusType !== "APPROVED") throw new TypeError("Only an approved time-off request starts.");
                    // The request starts when its period does: move the clock there if it lies ahead.
                    const ahead = Date.parse(row.timeOffPeriod?.period?.start) - local.now();
                    if (ahead > 0) await local.advance(ahead);
                } else {
                    row.status = { ...row.status, statusType: one(input.status, ["APPROVED", "REJECTED"], "a status"),
                        changedByUserId: userId, changedByUserName: caller.name ?? "", changedAt: at, note: input.note ?? null };
                }
                break;
            case "workspaces.addUser":
            case "workspaces.addLimitedUsers": {
                const limited = change === "workspaces.addLimitedUsers";
                const values = known(Array.isArray(limited ? input.names : input.emails) && (limited ? input.names : input.emails).length ?
                    (limited ? input.names : input.emails) : undefined, limited ? "names" : "emails");
                row = values.map(value => {
                    const id = newId();
                    return { id, name: limited ? String(value) : String(value).split("@")[0], email: limited ? "" : String(value),
                        status: limited ? "LIMITED" : "PENDING_EMAIL_VERIFICATION", roles: [], settings: { timeZone: "UTC" } };
                });
                state.users.push(...row);
                break;
            }
            case "workspaces.joinUser":
            case "workspaces.updateUserStatus":
                row = member(input.userId);
                if (row.id === userId) throw new TypeError("Choose another member than the caller.");
                row.status = change === "workspaces.joinUser" ? "ACTIVE" : one(input.status, ["ACTIVE", "INACTIVE"], "a status");
                break;
            case "workspaces.changeUserEmail":
                row = member(input.userId ?? userId);
                row.oldEmail = row.email;
                row.email = String(known(input.email, "email"));
                break;
            case "workspaces.removeMember": {
                const removed = member(input.userId);
                if (removed.id === userId) throw new TypeError("Choose another member than the caller.");
                state.users.splice(state.users.indexOf(removed), 1);
                row = removed;
                break;
            }
            case "timeEntries.restore":
            case "expenses.restore": {
                const table = change === "expenses.restore" ? "expenses" : "entries";
                const id = change === "expenses.restore" ? input.expenseId : input.timeEntryId;
                row = known(trash.get(id), "deleted record");
                if (state[table].some(item => item.id === id)) throw new TypeError("The record is not deleted.");
                trash.delete(id);
                state[table].push(row);
                break;
            }
            case "timeEntries.split": {
                const entry = known(state.entries.find(item => item.id === input.timeEntryId), "time entry");
                const { start, end } = entry.timeInterval;
                const cut = Date.parse(input.at ?? new Date((Date.parse(start) + Date.parse(end)) / 2).toISOString());
                if (!end || !(cut > Date.parse(start) && cut < Date.parse(end))) throw new TypeError("Split a stopped entry inside its interval.");
                const iso = ms => new Date(ms).toISOString().replace(".000Z", "Z");
                const second = { ...structuredClone(entry), id: newId(),
                    timeInterval: { ...entry.timeInterval, start: iso(cut), duration: isoDuration(iso(cut), end) } };
                entry.timeInterval = { ...entry.timeInterval, end: iso(cut), duration: isoDuration(start, iso(cut)) };
                state.entries.push(second);
                // One delivery, for the entry that was split; the new entry also comes back in the record.
                row = entry;
                await commit({ action: change, params: input }, structuredClone(row), input);
                return { change, record: structuredClone([entry, second]) };
            }
            default: return assertNever(change);
        }
        const record = structuredClone(row);
        if (change === "workspaces.changeUserEmail") delete row.oldEmail;
        await commit({ action: change, params: input }, record, input);
        return { change, record };
    }

    return {
        ...local, addonUserId, publicKeyPem: tokens.publicKeyPem, sendLifecycle, sendComponent, sendFromComponent, sendWebhook, act,
        get addonId() { return ids.addonId; },
        get jwksUrl() { return new URL(jwksPath, urls.backendUrl).href; },
        get authToken() { return installation.authToken; },
        get url() { return urls.backendUrl; },
        get backendUrl() { return urls.backendUrl; },
        get reportsUrl() { return urls.reportsUrl; },
        get ptoUrl() { return urls.ptoUrl; },
        async listen(port = 0) {
            if (options.serviceOrigin !== undefined) throw new TypeError("Credentials already use serviceOrigin.");
            if (!Number.isInteger(port) || port < 0 || port > maxPort) throw new RangeError("Specify a valid loopback port.");
            const url = await local.listen(port);
            urls = services(new URL(url).origin);
            installation.authToken = installationToken();
            return url;
        },
    };
}
