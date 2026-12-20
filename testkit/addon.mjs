import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
import { CLOCKIFY_WEBHOOK_EVENT_NAMES } from "@apet97/clockify115-sdk/webhook-events";
import scopeMap from "../spec/surface/addon-scopes.json" with { type: "json" };
import { createClockifyEmulator } from "./emulator.mjs";
import { emulatorRoles } from "./emulator-controls.mjs";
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
const defaultTtlSeconds = 3_600;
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

function signer(context, seconds, ttl) {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: rsaBits });
    const credentials = new Map();
    function jwt(kind, claims) {
        const iat = seconds();
        const exp = iat + ttl;
        const input = header + "." + encode({ ...context, iat, exp, jti: randomUUID(), ...claims });
        const token = input + "." + sign("RSA-SHA256", Buffer.from(input), privateKey).toString("base64url");
        switch (kind) {
            case "signature": return token;
            case "viewer":
            case "installation":
                if (credentials.size >= maxCredentials) {
                    for (const [key, record] of credentials) if (record.exp <= iat) credentials.delete(key);
                    if (credentials.size >= maxCredentials) throw new RangeError("Too many active credentials.");
                }
                credentials.set(token, { kind, exp });
                return token;
            default: return assertNever(kind);
        }
    }
    return {
        jwt, publicKeyPem: publicKey.export({ format: "pem", type: "spki" }),
        jwks: { keys: [{ ...publicKey.export({ format: "jwk" }), use: "sig", alg: "RS256" }] },
        identify(token) {
            const credential = credentials.get(token);
            return credential?.exp > seconds() ? credential.kind : "invalid";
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

const userPayload = (local, id) => {
    const { name, email } = local.state.users.find(user => user.id === id) ?? {};
    return { id, name: name ?? "", email: email ?? "", workspaceId: local.workspaceId };
};

function approvalPayload(local, event, row) {
    const { owner, ...rest } = row;
    // NEW_APPROVAL_REQUEST names the owner in full; the constructed status update keeps the flat ownerId.
    return event === "NEW_APPROVAL_REQUEST" ? { ...rest, workspaceId: local.workspaceId, owner } :
        { ...rest, workspaceId: local.workspaceId, ownerId: owner.userId };
}

function timeOffPayload(local, row) {
    const user = local.state.users.find(item => item.id === row.userId);
    const { start, end } = row.timeOffPeriod?.period ?? {};
    return {
        id: row.id, workspaceId: local.workspaceId, userId: row.userId, policyId: row.policyId,
        timeZone: user?.settings?.timeZone ?? "UTC", halfDay: row.timeOffPeriod?.halfDay ?? false,
        timeOffPeriod: { period: { start, end: end ?? start } }, note: row.note || null, balanceDiff: row.balanceDiff ?? 0,
        createdAt: row.createdAt ?? new Date(local.now()).toISOString(), requesterUserId: row.requesterUserId ?? row.userId,
        excludeDays: [], negativeBalanceUsed: 0, balanceValueAtRequest: row.balanceValueAtRequest ?? 0,
        status: {
            statusType: row.status?.statusType ?? "PENDING", changedByUserId: row.status?.changedByUserId ?? null,
            changedByUserName: row.status?.changedByUserName ?? null, changedAt: row.status?.changedAt ?? null,
            note: row.status?.note ?? null,
        },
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
            hourlyRate: { amount: rates.hourlyRate?.amount ?? 0 }, costRate: { amount: rates.costRate?.amount ?? 0 },
        },
    };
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
        isLocked: row.isLocked ?? false, timeInterval: { start, end, duration },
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
    if (action.startsWith("approvals.")) return approvalPayload(local, event, row);
    if (action.startsWith("timeOff.")) return timeOffPayload(local, row);
    if (event === "BALANCE_UPDATED") {
        return { workspaceId: local.workspaceId, userId: row.userId, value: String(body.value ?? ""), note: body.note ?? "",
            updatedBy: local.userId };
    }
    if (event === "USERS_INVITED_TO_WORKSPACE") {
        return { workspaceId: local.workspaceId, inviter: userPayload(local, local.userId), invitedUserEmails: row.map(user => user.email) };
    }
    if (event === "LIMITED_USERS_ADDED_TO_WORKSPACE") {
        return { workspaceId: local.workspaceId, inviter: userPayload(local, local.userId), invitedUserNames: row.map(user => user.name) };
    }
    if (action.startsWith("workspaces.")) {
        const user = { id: row.id, name: row.name ?? "", email: row.email ?? "", workspaceId: local.workspaceId };
        return event === "USER_EMAIL_CHANGED" ? { ...user, oldEmail: row.oldEmail } : user;
    }
    if (event === "BILLABLE_RATE_UPDATED") return ratePayload(local, params, row, body.hourlyRate ?? body);
    if (event === "COST_RATE_UPDATED") return ratePayload(local, params, row, body.costRate ?? body);
    if (action.startsWith("projects.")) return { ...row, hourlyRate: row.hourlyRate ?? undefined };
    // Seen live on 2026-12-20: NEW_TASK, TASK_UPDATED and TASK_DELETED deliveries carry the workspace ID.
    if (action.startsWith("tasks.")) return { ...row, workspaceId: local.workspaceId };
    if (action.startsWith("scheduling.")) return { ...row, assignmentId: row.id, workspaceId: local.workspaceId };
    if (action.startsWith("expenses.")) {
        return { ...row, projectId: row.projectId ?? "", fileId: row.fileId ?? "", expenseId: row.id, total: row.quantity };
    }
    if (action.startsWith("invoices.")) {
        const invoice = local.state.invoices.find(item => item.id === row.id);
        const client = local.state.clients.find(item => item.id === invoice.clientId);
        return {
            // The add-on checks every delivery against its workspace.
            ...invoice, workspaceId: local.workspaceId, clientName: client.name, clientAddress: client.address ?? "", note: invoice.note ?? "", subject: "",
            subtotal: 0, discount: 0, tax: 0, tax2: 0, discountAmount: 0, taxAmount: 0, tax2Amount: 0,
        };
    }
    // Every add-on delivery is checked against its workspace, so user payloads carry it as well.
    if (event === "USER_UPDATED") return userPayload(local, params.userId);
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
    const { manifest, region = "global", developer = false, issuer = "clockify", tokenTtlSeconds = defaultTtlSeconds,
        addonId = randomBytes(idBytes).toString("hex") } = options;
    const key = text(manifest?.key, "manifest key");
    text(addonId, "add-on ID");
    text(issuer, "issuer");
    if (!Number.isSafeInteger(tokenTtlSeconds) || tokenTtlSeconds < 0 || tokenTtlSeconds > maxTtlSeconds) {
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
    let commit;
    const trash = new Map();
    const local = createClockifyEmulator({ ...options, region: "global", tokenType: "apiKey" }, {
        operationPath, refusal, send,
        installation: token => tokens.identify(token) === "installation",
        notifications: (...args) => notifications(local, ...args),
        connect: deliver => commit = deliver,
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
    const tokens = signer({ ...ids, iss: issuer, sub: key, type: "addon" }, seconds, tokenTtlSeconds);
    const installationToken = () => tokens.jwt("installation", { ...urls, user: userId });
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

    function refusal(token, action) {
        if (token === null) return;
        const kind = tokens.identify(token);
        if (kind === "invalid") return { status: 401, body: { code: 4017, message: "Invalid or expired add-on token." } };
        const message = scopeRefusal(action, scopes, addonId);
        if (message) return { status: 401, body: { code: 401, message } };
        if (kind === "installation" && action === "sharedReports.create") {
            return { status: 403, body: { code: 403, message: "You don't have a permission for that action" } };
        }
    }

    function lifecycleMessage(type, data) {
        switch (type) {
            case "INSTALLED":
                return {
                    asUser: userId, addonUserId: userId, apiUrl: urls.backendUrl,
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
            case "INSTALLED": return tokens.identify(payload.authToken) === "installation" ? "ACTIVE" : current;
            case "DELETED": return "DELETED";
            default: return assertNever(type);
        }
    }

    async function sendLifecycle(type, data = {}) {
        if (type === "INSTALLED" && (status === "DELETED" || tokens.identify(installation.authToken) === "invalid")) {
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

    function viewerToken({ theme = "DEFAULT", language = "EN", timezone = options.timeZone ?? "UTC", role = local.role, user = userId } = {}) {
        if (!emulatorRoles.includes(role)) throw new TypeError("Unknown emulator role.");
        if (!local.state.users.some(member => member.id === user)) throw new TypeError("The viewer is not a workspace member.");
        return tokens.jwt("viewer", { ...urls, user, workspaceRole: role.toUpperCase(), theme, language, timezone });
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
                    owner: { userId: owner.id, userName: owner.name ?? "", timezone: owner.settings?.timeZone ?? "UTC",
                        startOfWeek: owner.settings?.weekStart ?? "MONDAY" },
                    status: { state: "PENDING", updatedBy: userId, updatedByUserName: caller.name ?? "", updatedAt: at, note: "" } };
                state.approvals.push(row);
                break;
            }
            case "approvals.updateStatus":
                row = known(state.approvals.find(item => item.id === input.approvalRequestId), "approval request");
                row.status = { state: one(input.state, ["APPROVED", "REJECTED", "WITHDRAWN_APPROVAL"], "a state"), updatedBy: userId,
                    updatedByUserName: caller.name ?? "", updatedAt: at, note: input.note ?? "" };
                break;
            case "timeOff.changeTimeOffRequestStatus":
            case "timeOff.update":
            case "timeOff.start":
                row = known(state.timeOffRequests.find(item => item.id === input.requestId), "time-off request");
                if (change === "timeOff.update") {
                    if (input.note !== undefined) row.note = String(input.note);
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
                break;
            }
            default: return assertNever(change);
        }
        const record = structuredClone(row);
        if (change === "workspaces.changeUserEmail") delete row.oldEmail;
        await commit({ action: change, params: input }, record, input);
        return { change, record };
    }

    return {
        ...local, addonId, publicKeyPem: tokens.publicKeyPem, sendLifecycle, sendComponent, sendFromComponent, sendWebhook, act,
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
