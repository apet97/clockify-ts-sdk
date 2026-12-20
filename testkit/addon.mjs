import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
import { CLOCKIFY_WEBHOOK_EVENT_NAMES } from "@apet97/clockify115-sdk/webhook-events";
import scopeMap from "../spec/surface/addon-scopes.json" with { type: "json" };
import { createClockifyEmulator } from "./emulator.mjs";
import { emulatorRoles } from "./emulator-controls.mjs";
import { releaseDelivery } from "./emulator-webhooks.mjs";
import { assertNever } from "./entry-shapes.mjs";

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

// developer.clockify.me signs its API and report URLs, and the INSTALLED apiUrl, without /v1 (measured);
// the emulator's own backendUrl stays the versioned base that callers append paths to.
function signedServices(urls) {
    if (!urls.backendUrl.startsWith(developerApi + "/")) return urls;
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

function signer(context, seconds, ttlOf) {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: rsaBits });
    const credentials = new Map();
    function jwt(kind, claims) {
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
};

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
            ...invoice, clientName: client.name, clientAddress: client.address ?? "", note: invoice.note ?? "", subject: "",
            subtotal: 0, discount: 0, tax: 0, tax2: 0, discountAmount: 0, taxAmount: 0, tax2Amount: 0,
        };
    }
    if (event === "USER_UPDATED") {
        const { id, name, email } = local.state.users.find(user => user.id === params.userId);
        return { id, name: name ?? "", email: email ?? "" };
    }
    if (action.startsWith("userGroups.")) return { ...row, workspaceId: local.workspaceId, teamManagers: row.teamManagers ?? [] };
    return row;
}

function notifications(local, hooks, route, response, body) {
    const { action } = route;
    if (!hooks.length || !events[action]) return [];
    const names = [events[action]];
    if (names[0] === "NEW_TIME_ENTRY" && response?.timeInterval?.end === null) names[0] = "NEW_TIMER_STARTED";
    if (action === "projects.update") {
        if (body.hourlyRate) names.push("BILLABLE_RATE_UPDATED");
        if (body.costRate) names.push("COST_RATE_UPDATED");
    }
    const targets = hooks.filter(hook => names.includes(hook.event));
    if (!targets.length) return [];
    const rows = Array.isArray(response) ? response : [response];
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
    const local = createClockifyEmulator({ ...options, region: "global", tokenType: "apiKey" }, {
        operationPath, refusal, send,
        installation: token => tokens.identify(token) === "installation",
        notifications: (...args) => notifications(local, ...args),
        snapshot({ action, params }) {
            if (action === "timeEntries.delete") return local.state.entries.find(row => row.id === params.timeEntryId);
            if (action === "expenses.delete") return local.state.expenses.find(row => row.id === params.expenseId);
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
    const installationToken = () => tokens.jwt("installation", { ...signedServices(urls), user: addonUserId });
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
        const message = scopeRefusal(action, scopes, ids.addonId);
        if (message) return { status: 401, body: { code: 401, message } };
        if (kind === "installation" && action === "sharedReports.create") {
            return { status: 403, body: { code: 403, message: "You don't have a permission for that action" } };
        }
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
            case "INSTALLED": return tokens.identify(payload.authToken) === "installation" ? "ACTIVE" : current;
            case "DELETED": return "DELETED";
            default: return assertNever(type);
        }
    }

    async function sendLifecycle(type, data = {}) {
        if (type === "INSTALLED" && (status === "DELETED" || tokens.identify(installation.authToken) === "invalid")) {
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
    function viewerToken({ theme = "DEFAULT", language = "EN", timezone, role = local.role, user = userId } = {}) {
        if (!emulatorRoles.includes(role)) throw new TypeError("Unknown emulator role.");
        if (!local.state.users.some(member => member.id === user)) throw new TypeError("The viewer is not a workspace member.");
        return tokens.jwt("viewer", { ...signedServices(urls), user, workspaceRole: role.toUpperCase(), theme, language,
            ...(timezone !== undefined && { timezone }) });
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

    return {
        ...local, addonUserId, publicKeyPem: tokens.publicKeyPem, sendLifecycle, sendComponent, sendFromComponent, sendWebhook,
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
