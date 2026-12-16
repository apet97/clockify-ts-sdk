import { generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
import scopeMap from "../spec/surface/addon-scopes.json" with { type: "json" };
import { createClockifyEmulator } from "./emulator.mjs";
import { assertNever } from "./emulator-faults.mjs";

const permissions = new Map(scopeMap.operations.map(({ operation, addonScope }) => [operation, addonScope]));
const regions = new Map([["eu", "euc1"], ["us", "use2"], ["uk", "euw2"], ["au", "apse2"]]);
const globalApi = "https://api.clockify.me";
const globalReports = "https://reports.api.clockify.me";
const developerApi = "https://developer.clockify.me";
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
const dispatchTimeoutMs = 30_000;
const defaultTtlSeconds = 3_600;
const maxTtlSeconds = 365 * 86_400;
const rsaBits = 2048;
const idBytes = 12;
const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
const header = encode({ alg: "RS256", typ: "JWT" });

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
function operationPath(url) {
    if (!serviceOrigins.has(url.origin) && !localHttp(url)) {
        throw new TypeError("Expected a Clockify HTTPS or loopback HTTP URL.");
    }
    return url.pathname.replace(/^\/(?:api\/|report\/)?v1\//, "/");
}

function receiver({ handler, addonUrl, manifest }) {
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
        const result = await (handler ? handler(request) : fetch(request, { signal: globalThis.AbortSignal.timeout(dispatchTimeoutMs) }));
        if (!(result instanceof Response)) throw new TypeError("The add-on must return a Response.");
        return result;
    }
    function post(path, signature, body, headers) {
        return dispatch(new Request(url(path), {
            method: "POST", redirect: "error", body, headers: {
                "content-type": "application/json", "clockify-signature": signature,
                "clockify-webhook-signature": signature, ...headers,
            },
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

function notifications(hooks, { action, params }, response, body) {
    if (!hooks.length || !events[action]) return [];
    const names = [events[action]];
    if (names[0] === "NEW_TIME_ENTRY" && response?.timeInterval?.end === null) names[0] = "NEW_TIMER_STARTED";
    if (action === "projects.update") {
        if (body.hourlyRate) names.push("BILLABLE_RATE_UPDATED");
        if (body.costRate) names.push("COST_RATE_UPDATED");
    }
    const targets = hooks.filter(hook => names.includes(hook.event));
    if (!targets.length) return [];
    const deletedId = params.timeEntryId ?? params.expenseId;
    const rows = Array.isArray(response) ? response : [response ?? { id: deletedId, ...params }];
    return rows.flatMap(row => {
        const payload = JSON.stringify(row);
        return targets.map(hook => ({ hook, payload }));
    });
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
        return { event: text(event, "webhook event"), path };
    });
    let urls = services(serviceOrigin(region, developer));
    const local = createClockifyEmulator({ ...options, region: "global", tokenType: "apiKey" }, {
        operationPath, refusal, send, notifications,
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

    function lifecycleMessage(type, data, current) {
        switch (type) {
            case "INSTALLED":
                return { status: "ACTIVE", payload: {
                    asUser: userId, addonUserId: userId, apiUrl: urls.backendUrl,
                    authToken: installation.authToken, webhooks: [...installation.paths.values()],
                } };
            case "DELETED": return { status: "DELETED", payload: { asUser: userId } };
            case "STATUS_CHANGED":
                if (!["ACTIVE", "INACTIVE"].includes(data.status)) throw new TypeError("Supply ACTIVE or INACTIVE.");
                return { status: current === "DELETED" ? current : data.status, payload: { status: data.status } };
            case "SETTINGS_UPDATED": {
                const settings = list(data.settings, maxSettings, "settings").map(({ id, name, value }) => {
                    if (value === undefined) throw new TypeError("Supply a setting value.");
                    return { id: text(id, "setting ID"), name: text(name, "setting name"), value };
                });
                return { status: current, payload: { settings } };
            }
            default: return assertNever(type);
        }
    }

    async function sendLifecycle(type, data = {}) {
        if (type === "INSTALLED" && (status === "DELETED" || tokens.identify(installation.authToken) === "invalid")) {
            installation = issueInstallation();
        }
        const next = lifecycleMessage(type, data, status);
        const path = lifecycle.get(type) ?? "/lifecycle/" + type.toLowerCase().replaceAll("_", "-");
        const signature = tokens.jwt("signature");
        const result = await receiverApi.post(path, signature, JSON.stringify({ ...ids, ...next.payload }),
            { "x-addon-lifecycle-token": signature });
        if (result.ok) {
            if (type === "DELETED") tokens.revoke();
            status = next.status;
        }
        return result;
    }

    function sendComponent(path = component, { theme = "DEFAULT", language = "EN", timezone = "UTC" } = {}) {
        const url = receiverApi.url(path);
        url.searchParams.set("auth_token", tokens.jwt("viewer", {
            ...urls, user: userId, workspaceRole: local.role.toUpperCase(), theme, language, timezone,
        }));
        return receiverApi.dispatch(new Request(url, { redirect: "error" }));
    }

    function send(hook, body, id) {
        return receiverApi.post(hook.path, installation.paths.get(hook.path).authToken, body, {
            "clockify-webhook-event-type": hook.event, "idempotency-key": text(id, "idempotency key"),
        });
    }

    async function sendWebhook(event, payload, { path, idempotencyKey = randomUUID() } = {}) {
        const matches = installation.hooks.filter(hook => hook.event === event && (path === undefined || hook.path === path));
        if (matches.length !== 1) throw new TypeError("Select one manifest webhook by event and path.");
        return send(matches[0], JSON.stringify(payload), idempotencyKey);
    }

    return {
        ...local, addonId, publicKeyPem: tokens.publicKeyPem, sendLifecycle, sendComponent, sendWebhook,
        get authToken() { return installation.authToken; },
        get url() { return urls.backendUrl; },
        get backendUrl() { return urls.backendUrl; },
        get reportsUrl() { return urls.reportsUrl; },
        get ptoUrl() { return urls.ptoUrl; },
        async listen(port = 0) {
            if (!Number.isInteger(port) || port < 0 || port > maxPort) throw new RangeError("Specify a valid loopback port.");
            const url = await local.listen(port);
            urls = services(new URL(url).origin);
            installation.authToken = installationToken();
            return url;
        },
    };
}
