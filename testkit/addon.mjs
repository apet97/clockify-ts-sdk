import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
import { approvalPeriod } from "@apet97/clockify115-sdk/dates";
import { WEBHOOK_PAYLOAD_EVIDENCE } from "@apet97/clockify115-sdk/webhook-codecs";
import { CLOCKIFY_WEBHOOK_EVENT_NAMES } from "@apet97/clockify115-sdk/webhook-events";
import scopeMap from "../spec/surface/addon-scopes.json" with { type: "json" };
import { createClockifyEmulator } from "./emulator.mjs";
import { requestView } from "./emulator-approval-list.mjs";
import { followPeriod, heldRecords, inSubmittedWeek, keepSubmissions } from "./emulator-approval-records.mjs";
import { approvalPerson, approvalPeriods, approvals } from "./emulator-approvals.mjs";
import { emulatorRoles, rosterAssignment } from "./emulator-controls.mjs";
import { entryLocked } from "./emulator-expenses.mjs";
import { fromTasks, projectFields } from "./emulator-project-controls.mjs";
import { levelAmount, membershipState, rateLevels, setMembershipStatus, workspaceMember } from "./emulator-people-rules.mjs";
import { movedRequest } from "./emulator-timeoff.mjs";
import { explained, malformedId, operationPath } from "./emulator-values.mjs";
import { releaseDelivery } from "./emulator-webhooks.mjs";
import { amountOf, clientDocument, money, projectDocument, taskDocument } from "./emulator-changes.mjs";
import { activeMembership, assertNever, isoDuration, personSettings, projectDuration, zonedInterval, zonedWallClock } from "./entry-shapes.mjs";

const permissions = new Map(scopeMap.operations.map(({ operation, addonScope, service }) => [operation, { ...addonScope, service }]));
/**
 * The reads that were recorded with a user token and without the scope (addon-installation-token.json, `scopes`). That recording is held out, and
 * no readable one shows these answers. They stay because an add-on that calls without a declared scope is a normal case, and its author needs to see
 * the refusal offline.
 */
const scopedReads = ["projects.list", "clients.list", "tags.list", "users.list", "timeEntries.listInProgress", "customFields.listForWorkspace", "holidays.list",
    "invoices.list", "expenses.list"];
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
// Clockify's documentation says of a webhook token that it does not expire. It names no end for a lifecycle token either.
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
function servicePath(url) {
    if (!serviceOrigins.has(url.origin) && !localHttp(url)) {
        throw new TypeError("Expected a Clockify HTTPS or loopback HTTP URL.");
    }
    return operationPath(url.pathname);
}

/** Sends requests to the add-on. `lastAnswer` gives the last entry of the twin's request log. */
function receiver({ handler, addonUrl, manifest, dispatchTimeoutMs = maxDispatchTimeoutMs }, lastAnswer) {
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
    /** The error for a request without an answer in time. An add-on often waits for the end of a Retry-After, so the text names one. */
    function timedOut({ method, url: address }, call) {
        const { status, retryAfter } = lastAnswer() ?? {};
        const error = new globalThis.DOMException(`${method} ${new URL(address).pathname} did not answer in ${dispatchTimeoutMs / 1000} s.` +
            (retryAfter === undefined ? "" : ` The last answer of Clockify was ${status} with Retry-After ${retryAfter}.`), "TimeoutError");
        // The stack of the call names the line of the test. That of the timer names none.
        error.stack = call.stack.replace("Error", `${error.name}: ${error.message}`);
        return error;
    }
    async function dispatch(request) {
        if (!handler && addonUrl === undefined) throw new TypeError("Supply handler or addonUrl to dispatch a request.");
        const controller = new AbortController();
        const { signal } = controller;
        const call = new Error();
        const timeout = handler ? Promise.withResolvers() : undefined;
        const dispatchTimer = setTimeout(() => {
            const error = timedOut(request, call);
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

// Measured (spec/evidence/recordings/addon-user-tokens-closed.json, `exchange` 0 to 3): a user token names the owner and the admin; a team manager and a
// member are both REGULAR_USER. A project manager was not measured: REGULAR_USER is inferred for that role.
const roleClaims = { owner: "OWNER", admin: "ADMIN" };
const elevated = role => role === "owner" || role === "admin";
const plain = role => role === "team_manager" || role === "member";
const answer = (status, code, message) => ({ status, body: { code, message } });
const denied = answer(403, 501, "Access Denied");
// Recorded for the token of a removed installation (addon-token.json, `reinstall`). No recording that a builder may read shows it for an unknown or
// expired token, or in the two states that `closed` names. It stays there too, because add-ons read code 4017 as "get another token, or wait".
const invalidToken = answer(401, 4017, "Token is not valid");
const exchangePath = /^\/(api\/)?addon\/user\/([^/]+)\/token$/;

const failedInstall = "after an INSTALLED that the add-on did not answer with success";
const removedAddon = "after the add-on was removed";

const newKeyPair = () => generateKeyPairSync("rsa", { modulusLength: rsaBits });
/** Making an RSA pair is most of the cost of an emulator, so the emulators of a process share one, made for the first of them. */
let sharedKeyPair;

function signer(context, seconds, ttlOf, ownKeyPair) {
    const { privateKey, publicKey } = ownKeyPair ? newKeyPair() : sharedKeyPair ??= newKeyPair();
    const credentials = new Map();
    /** `bearer` says who a request with this token acts as, and `installation` for which installation it was issued. The claims hold neither. */
    function jwt(kind, claims, bearer, installation) {
        const iat = seconds();
        const exp = iat + ttlOf(kind);
        const input = header + "." + encode({ ...context(), iat, exp, jti: randomUUID(), ...claims });
        const token = input + "." + sign("RSA-SHA256", Buffer.from(input), privateKey).toString("base64url");
        switch (kind) {
            case "signature": return token;
            case "viewer":
            case "installation":
                if (credentials.size >= maxCredentials) {
                    for (const [key, record] of credentials) if (record.exp <= iat || record.installation.removed) credentials.delete(key);
                    if (credentials.size >= maxCredentials) throw new RangeError("Too many active credentials.");
                }
                credentials.set(token, { kind, exp, bearer, installation });
                return token;
            default: return assertNever(kind);
        }
    }
    return {
        jwt, publicKeyPem: publicKey.export({ format: "pem", type: "spki" }),
        jwks: { keys: [{ ...publicKey.export({ format: "jwk" }), use: "sig", alg: "RS256" }] },
        /** The kind, the bearer and the installation of an installation or user token that is signed here and not expired. */
        read(token) {
            const credential = credentials.get(token);
            return credential?.exp > seconds() ? credential : undefined;
        },
    };
}

function scopeRefusal(operation, scopes, addonId) {
    const rule = permissions.get(operation);
    if (!rule) return;
    switch (rule.status) {
        case "unreachable": return "API is not accessible.";
        case "documented":
        case "recorded": {
            if (scopes.has(rule.scope)) return;
            const sentence = `Addon with id ${addonId} does not have permission ${rule.scope}.`;
            // The regular service sends the sentence in quotation marks, and the reports service without them (addon-scopes-partial.json, `answers` 6 and 173).
            return rule.service === "reports" ? sentence : JSON.stringify(sentence);
        }
        case "unverified": return;
        default: return assertNever(rule.status);
    }
}

const events = {
    "clients.create": "NEW_CLIENT", "clients.update": "CLIENT_UPDATED", "clients.delete": "CLIENT_DELETED",
    "projects.create": "NEW_PROJECT", "projects.update": "PROJECT_UPDATED", "projects.delete": "PROJECT_DELETED",
    "projects.updateTemplate": "PROJECT_UPDATED", "projects.setMembers": "PROJECT_UPDATED",
    "projects.updateMemberships": "PROJECT_UPDATED", "projects.updateEstimate": "PROJECT_UPDATED",
    "projects.updateUserHourlyRate": "BILLABLE_RATE_UPDATED", "projects.updateUserCostRate": "COST_RATE_UPDATED",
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
    "invoices.create": "NEW_INVOICE", "invoices.update": "INVOICE_UPDATED", "invoices.updateStatus": "INVOICE_UPDATED",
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

// The other events that some changes raise (spec/evidence/webhook-log). raised() decides when.
const further = {
    "projects.update": ["BILLABLE_RATE_UPDATED", "COST_RATE_UPDATED"], "projects.delete": ["TASK_DELETED"],
    "projects.updateUserHourlyRate": ["PROJECT_UPDATED"], "projects.updateUserCostRate": ["PROJECT_UPDATED"],
    "timeEntries.create": ["NEW_TIMER_STARTED", "TIMER_STOPPED"], "timeEntries.createForUser": ["NEW_TIMER_STARTED", "TIMER_STOPPED"],
    "timeEntries.update": ["TIMER_STOPPED"], "timeEntries.startTimer": ["TIMER_STOPPED"],
    "timeEntries.split": ["TIME_ENTRY_UPDATED", "NEW_TIME_ENTRY"], "timeEntries.restore": ["NEW_TIME_ENTRY"],
    "timeOff.changeTimeOffRequestStatus": ["TIME_OFF_REQUEST_REJECTED"], "workspaces.updateUserStatus": ["USER_DEACTIVATED_ON_WORKSPACE"],
};

/** Each change that raises a webhook event, with every event it can raise. */
export const ADDON_EMULATOR_EVENTS = Object.freeze(Object.fromEntries(Object.entries(events).map(([change, event]) =>
    [change, Object.freeze([event, ...further[change] ?? []])])));

/** The changes act() makes, each as a workspace user makes it in Clockify. */
export const ADDON_EMULATOR_CHANGES = Object.freeze([
    "approvals.submit", "approvals.updateStatus", "timeOff.changeTimeOffRequestStatus", "timeOff.update", "timeOff.start",
    "workspaces.addUser", "workspaces.addLimitedUsers", "workspaces.joinUser", "workspaces.updateUserStatus",
    "workspaces.removeMember", "workspaces.changeUserEmail", "timeEntries.restore", "timeEntries.split", "expenses.restore",
]);

// Payload builders. Shapes follow the live deliveries under spec/evidence/webhook-deliveries and
// spec/evidence/webhook-log where one exists; the rest follow the SDK webhook codecs, and unrecorded() names them.
// testkit/test/addon-deliveries.test.mjs compares every recorded delivery with the twin's.
// Recorded user and invoice deliveries carry no workspaceId: the signed token names the workspace.

/**
 * A user as recorded for USER_ACTIVATED_ON_WORKSPACE and USER_DEACTIVATED_ON_WORKSPACE. The settings are those of a read,
 * except that a delivery names the task filter differently and also has darkTheme. Both are recorded only as false.
 */
function userPayload(user) {
    const { projectPickerTaskFilter: _named, ...settings } = { ...personSettings("UTC"), ...structuredClone(user.settings ?? {}) };
    return { id: user.id, email: user.email ?? "", name: user.name ?? "", profilePicture: user.profilePicture ?? "",
        settings: { ...settings, darkTheme: false, projectPickerSpecialFilter: false } };
}
const findUser = (local, id) => local.state.users.find(user => user.id === id) ?? { id };
const zoneOf = user => user?.settings?.timeZone ?? "UTC";

/** An approval request as recorded for NEW_APPROVAL_REQUEST and APPROVAL_REQUEST_STATUS_UPDATED. */
function approvalPayload(local, { id }) {
    const stored = byId(local.state.approvals, id), row = requestView(stored, local), { entries } = heldRecords(stored, local.state);
    const creator = findUser(local, row.creator.userId);
    return {
        id, workspaceId: local.workspaceId, dateRange: row.dateRange, owner: row.owner,
        // A read shows no zone.
        status: { ...row.status, updatedAtTimeZone: row.status.state === "PENDING" ? null : zoneOf(findUser(local, row.status.updatedBy)) },
        statuses: [], type: row.type,
        creator: { userId: creator.id, userTimeZone: zoneOf(creator), userName: creator.name ?? "", userEmail: creator.email ?? "" },
        timeEntries: entries.map(entry => ({ id: entry.id, projectId: entry.projectId ?? null })), expenses: [],
        timeViewMode: "TIME_SENSITIVE_VIEW", approvalHistories: [],
    };
}

const administrators = ({ state }) => state.users.filter(user => user.roles?.some(binding => binding?.role === "WORKSPACE_ADMIN"));
const isActive = (user, local) => user.status === "ACTIVE" && membershipState(user.id, local) === "ACTIVE";

/** A time-off request as recorded for TIME_OFF_REQUESTED, _APPROVED, _REJECTED and _WITHDRAWN. */
function timeOffPayload(local, event, row) {
    const user = findUser(local, row.userId);
    const requester = findUser(local, row.requesterUserId ?? row.userId);
    const { start, end } = row.timeOffPeriod?.period ?? {};
    const status = row.status ?? {};
    const withdrawn = event === "TIME_OFF_REQUEST_WITHDRAWN";
    const decider = status.changedByUserId ? findUser(local, status.changedByUserId) : undefined;
    // Recorded: each administrator receives the request with a count of 1. After the decision the requester stands
    // before them and each count is 0. A withdrawn request has no recipient, and its status is still PENDING.
    const informed = administrators(local).filter(item => isActive(item, local)).map(item => item.id);
    const recipients = withdrawn ? [] : decider ? [...new Set([row.userId, ...informed])] : informed;
    const changedAt = decider ? status.changedAt ?? new Date(local.now()).toISOString() : null;
    return {
        id: row.id, workspaceId: local.workspaceId, policyId: row.policyId, userId: row.userId,
        requesterUserId: requester.id, timeZone: zoneOf(user),
        timeOffPeriod: { period: { start, end: end ?? start }, halfDay: row.timeOffPeriod?.halfDay ?? false,
            halfDayPeriod: row.timeOffPeriod?.halfDayPeriod ?? "NOT_DEFINED", halfDayHours: row.timeOffPeriod?.halfDayHours ?? null },
        status: { statusType: withdrawn ? "PENDING" : status.statusType ?? "PENDING", changedByUserId: decider?.id ?? null,
            changedByUserName: (decider ?? requester).name ?? null, changedForUserName: user.name ?? null,
            changedAt, changedAtTimeZone: decider ? zoneOf(decider) : null,
            note: status.note ?? null },
        note: row.note ?? "", createdAt: row.createdAt ?? new Date(local.now()).toISOString(), excludeDays: [],
        balanceDiff: row.balanceDiff ?? 0, negativeBalanceUsed: 0, balanceValueAtRequest: row.balance === undefined ? 0 : row.balance + (row.balanceDiff ?? 0),
        recipientsCount: Object.fromEntries(recipients.map(id => [id, decider ? 0 : 1])), recipients,
        updatedAt: row.updatedAt ?? null, updatedBy: row.updatedBy ?? null,
    };
}

const byId = (rows, id) => rows.find(row => row.id === id);
/** Recorded: a record inside another record's delivery says when it was last changed, once it was changed. */
const audited = (local, { id }) => local.changedAt.has(id) ? { auditMetadata: { updatedAt: local.changedAt.get(id) } } : {};

function taskPayload(local, row) {
    // Recorded: a delivery names no assignee as "", where a read answers null.
    return { ...taskDocument(row, local), assigneeId: row.assigneeIds?.[0] ?? row.assigneeId ?? "", estimate: row.estimate ?? "PT0S",
        sourceType: "PRODUCTION" };
}
const taskTime = (row, entries) => projectDuration(row.projectId, entries, row.id);

const clientPayload = (local, row) => ({ ...clientDocument(row, local), sourceType: "PRODUCTION" });

/** The part of a project that its own deliveries and those of its rate share: what an administrator reads. */
const projectPayload = (local, row) => ({ ...projectDocument(row, local), duration: "PT0S", currency: null, sourceType: "PRODUCTION" });

function projectEvent(local, event, row) {
    const client = byId(local.state.clients, row.clientId);
    // An ID in a nested record has the form of the database: its time, in seconds and in milliseconds.
    const objectId = id => {
        const timestamp = Number.parseInt(String(id).slice(0, 8), 16) || 0;
        return { timestamp, date: timestamp * 1000 };
    };
    const shown = client && clientPayload(local, client);
    const updated = event === "PROJECT_UPDATED";
    return {
        ...projectPayload(local, row), ...(updated && { duration: projectDuration(row.id, local.state.entries) }),
        ...(event === "NEW_PROJECT" && { sourceType: null }),
        tasks: updated ? local.state.tasks.filter(task => task.projectId === row.id)
            .map(task => ({ ...taskPayload(local, task), ...audited(local, task) })) : [],
        client: shown ? { ...shown, currencyId: shown.currencyId && objectId(shown.currencyId), ...audited(local, client) } : null,
    };
}

/** Recorded: a member's rate names the membership, and a project's own rate holds the whole project. */
function ratePayload(local, { userId }, project, key, change) {
    const member = userId && project.memberships.find(row => row.userId === userId);
    const { id, code } = local.workspace.currencies?.find(currency => currency.isDefault) ?? { id: "", code: "" };
    return {
        workspaceId: local.workspaceId, rateChangeSource: member ? "PROJECT_MEMBER" : "PROJECT",
        modifiedEntity: member ? projectPayload(local, { ...project, memberships: [member] }).memberships[0] : projectPayload(local, project),
        currency: { id, code }, amount: amountOf((member || project)[key]) ?? change.amount,
        // Without a since date the rate counts from the start of the day.
        since: change.since ?? new Date(local.now()).toISOString().slice(0, 10) + "T00:00:00Z",
    };
}

/** The rate of an entry: its own, else the one that a new entry would take. No recorded delivery has an entry whose task has a rate: noteGaps() says so. */
const entryRate = (local, row, project, key) => key === "hourlyRate" && !row.billable ? 0 :
    amountOf(row[key]) ?? levelAmount(rateLevels(row.userId, project, local), key);

/**
 * One value for each time-entry field of the workspace: the entry's, else the default of the field, else null. A split
 * also holds the field itself, and a restored entry lists only the visible fields, while the NEW_TIME_ENTRY of the same
 * change lists all (spec/evidence/webhook-log/page.json).
 */
function fieldValues({ state, workspaceId }, event, row) {
    const fields = state.customFields.filter(({ entityType, status }) => entityType === "TIMEENTRY" &&
        (event === "TIME_ENTRY_RESTORED" ? status === "VISIBLE" : status !== "INACTIVE"));
    // The delivery of a deletion shows the defaults, as it shows no rates (webhook-log/entries.json step 40).
    const held = event === "TIME_ENTRY_DELETED" ? [] : row.customFieldValues ?? [];
    return fields.map(field => {
        const { id, name, type, status, workspaceDefaultValue = null } = field;
        return { customFieldId: id, timeEntryId: row.id,
            value: held.find(item => item.customFieldId === id)?.value ?? workspaceDefaultValue, name,
            ...(event === "TIME_ENTRY_SPLIT" && { sourceType: "WORKSPACE", type, customFieldDto: {
                id, workspaceId, name, description: field.description ?? null, type, placeholder: field.placeholder ?? null,
                allowedValues: field.allowedValues ?? [], workspaceDefaultValue, onlyAdminCanEdit: field.onlyAdminCanEdit ?? false,
                required: field.required ?? false, status, entityType: "TIMEENTRY", projectDefaultValues: field.projectDefaultValues ?? [],
            } }) };
    });
}

/**
 * Every field is named here, so that a field of a stored entry that Clockify does not send stays out: only a split has
 * tagIds and taskId, and the tags and the task stand in each delivery as records.
 */
function entryPayload(local, event, row) {
    const { state, workspaceId } = local;
    const { start, end = null, duration = null } = row.timeInterval;
    const project = byId(state.projects, row.projectId), task = byId(state.tasks, row.taskId), user = byId(state.users, row.userId);
    // Approval fields come from the stored entry: an update reply's UNSUBMITTED is not a stored status.
    const stored = byId(state.entries, row.id) ?? row;
    const deleted = event === "TIME_ENTRY_DELETED";
    const rate = key => deleted ? null : entryRate(local, row, project, key);
    const own = rows => rows?.find(item => item.userId === row.userId);
    const userRate = key => money(workspaceMember(row.userId, local)[0]?.[key]);
    const { active, estimate, ...timeEstimate } = project ? projectPayload(local, project).timeEstimate : {};
    const seconds = text => ["H", "M", "S"].reduce((sum, unit, index) => sum + Number(new RegExp("(\\d+)" + unit).exec(text)?.[1] ?? 0) * 60 ** (2 - index), 0);
    const { currency: _currency, memberships: _memberships, ...shown } = project ? projectPayload(local, project) : {};
    return {
        id: row.id, description: row.description ?? null,
        ...(event === "TIME_ENTRY_SPLIT" && { taskId: row.taskId || null, tagIds: row.tagIds?.length ? row.tagIds : null }),
        userId: row.userId, billable: row.billable ?? false, projectId: row.projectId || null,
        timeInterval: { start, end, duration, ...zonedInterval(start, end, zoneOf(user)) }, workspaceId, isLocked: entryLocked(row, local.workspace.workspaceSettings),
        hourlyRate: rate("hourlyRate"), costRate: rate("costRate"),
        customFieldValues: fieldValues(local, event, row),
        type: row.type ?? "REGULAR", kioskId: row.kioskId ?? null, approvalStatus: stored.approvalStatus ?? null,
        detailedApprovalStatus: stored.detailedApprovalStatus ?? null, projectCurrency: null, currentApprovalLevel: null,
        currentlyRunning: end === null,
        project: project ? {
            ...shown, duration: projectDuration(project.id, state.entries), sourceType: null, accessOnPaidPlan: null,
            // Recorded: only the entry's own user, never the other members.
            memberships: [own(project.memberships)].filter(Boolean).map(member => ({ userId: member.userId, hourlyRate: money(member.hourlyRate),
                costRate: money(member.costRate), workspaceNickname: null })),
            activeEstimate: active ? "TIME" : "NONE", timeEstimate: { ...timeEstimate, estimate: seconds(estimate) },
            // Recorded: null for a project that never changed, where an unchanged task or tag has no such field.
            auditMetadata: null, ...audited(local, project),
        } : null,
        task: task ? { ...taskPayload(local, task), duration: taskTime(task, state.entries), ...audited(local, task) } : null,
        user: user ? { id: user.id, name: user.name, status: user.status, hourlyRate: userRate("hourlyRate"), costRate: userRate("costRate") } : null,
        tags: state.tags.filter(tag => row.tagIds?.includes(tag.id))
            .map(({ id, name, archived = false }) => ({ id, name, workspaceId, archived, ...audited(local, { id }) })),
    };
}

function eventPayload(local, event, { action, params }, row, body, before) {
    if (action.startsWith("timeEntries.")) return entryPayload(local, event, row);
    if (action.startsWith("approvals.")) return approvalPayload(local, row);
    if (action.startsWith("timeOff.")) return timeOffPayload(local, event, row);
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
    if (event === "BILLABLE_RATE_UPDATED") return ratePayload(local, params, row, "hourlyRate", body.hourlyRate ?? body);
    if (event === "COST_RATE_UPDATED") return ratePayload(local, params, row, "costRate", body.costRate ?? body);
    // Before the project's own events: a deleted project takes its tasks with it.
    if (/^(?:NEW_TASK$|TASK_)/.test(event)) {
        // The entries of a deleted task lose it. Recorded: the delivery still has their time.
        const { entries } = event === "TASK_DELETED" ? before : local.state;
        return { ...taskPayload(local, row), progress: null, duration: taskTime(row, entries) };
    }
    if (action.startsWith("projects.")) return projectEvent(local, event, row);
    if (action.startsWith("clients.")) {
        const client = clientPayload(local, row);
        return { ...client, currencyCode: local.workspace.currencies?.find(item => item.id === client.currencyId)?.code ?? null };
    }
    if (action.startsWith("scheduling.")) {
        return { taskId: null, taskName: null, startTime: null, note: null, excludeDays: [], includeNonWorkingDays: false,
            published: false, billable: true, recurring: null, billableAmountPerDay: null, costAmountPerDay: null, publishedBy: null,
            ...row, ...local.unshown.get(row.id), workspaceId: local.workspaceId };
    }
    if (action.startsWith("expenses.")) {
        const { locked: _locked, isLocked: _isLocked, ...expense } = row;
        return { ...expense, taskId: row.taskId ?? null, projectId: row.projectId ?? "", fileId: row.fileId ?? "",
            // Recorded: an amount of 12.5 is a quantity of 1 and a total of 1250. A stored expense has its amount as quantity.
            fileUrl: row.fileUrl ?? "", total: row.total ?? Math.round(row.quantity * 100) };
    }
    if (action.startsWith("invoices.")) {
        const invoice = local.state.invoices.find(item => item.id === row.id);
        const pick = ["id", "number", "status", "issuedDate", "dueDate", "currency", "clientId", "userId"];
        // The recorded deliveries hold no discount and no tax. The twin gives them the units of a read: without "Percent" in its
        // name, a percentage is 100 times as large (money-settings.json).
        const { amount = 0, subtotal = amount, discount = 0, tax = 0, tax2 = 0, taxAmount = 0, tax2Amount = 0 } = invoice;
        return {
            ...Object.fromEntries(pick.map(key => [key, invoice[key]])), status: invoice.status ?? "UNSENT",
            // Recorded for a line that was added by hand (webhook-log/records.json, step 5).
            items: (invoice.items ?? []).map((item, index) => ({ invoiceItemId: null, order: item.order ?? index + 1, description: item.description ?? "",
                quantity: item.quantity, unitPrice: item.unitPrice, entityIds: [], invoiceItemEntityType: null, itemType: item.itemType ?? "",
                applyTaxes: item.applyTaxes ?? "NONE", tax: false, tax2: false, entityType: null,
                amount: item.amount ?? Math.round(item.quantity * item.unitPrice / 100) })),
            subtotal, discount, tax, tax2, discountPercent: discount / 100, taxPercent: tax / 100, tax2Percent: tax2 / 100,
            discountAmount: subtotal + taxAmount + tax2Amount - amount, taxAmount, tax2Amount, amount,
            subject: invoice.subject ?? "", note: invoice.note ?? "", visibleZeroFields: invoice.visibleZeroFields ?? [],
            // Recorded: a new invoice has the company of the workspace, and an update that names none removes it.
            companyId: invoice.companyId ?? null,
            recurringSettingsId: null, recurringStatus: null, ccEmails: null, sourceType: event === "NEW_INVOICE" ? null : "PRODUCTION",
        };
    }
    if (event === "USER_UPDATED") return userPayload(findUser(local, params.userId));
    if (action.startsWith("userGroups.")) return { ...row, workspaceId: local.workspaceId, teamManagers: row.teamManagers ?? [] };
    return row;
}

/** The events of one change in the order Clockify sends them, each with the record it is about. */
function raised(local, { action, params }, reply, body, before) {
    const event = events[action], [table] = action.split(".");
    // A reply hides amounts from a role below admin. A delivery has them (webhook-log/entries.json steps 13, 18 and 24).
    const response = ["projects", "tasks"].includes(table) ? byId(local.state[table], reply.id) ?? byId(before[table], reply.id) : reply;
    const one = [response].flat();
    switch (action) {
        case "timeEntries.create":
        case "timeEntries.createForUser":
        case "timeEntries.duplicate":
        case "timeEntries.update":
        case "timeEntries.updateForUser":
        case "timeEntries.startTimer": {
            // The state before the change decides: a timer that has an end now was stopped, by whatever request.
            const runs = row => row.timeInterval?.end === null;
            const name = row => {
                const was = byId(before.entries, row.id);
                if (!was) return runs(row) ? "NEW_TIMER_STARTED" : "NEW_TIME_ENTRY";
                return runs(was) && !runs(row) ? "TIMER_STOPPED" : "TIME_ENTRY_UPDATED";
            };
            const replaced = before.entries.filter(row => runs(row) && !byId(one, row.id)).map(row => byId(local.state.entries, row.id));
            // An update delivers only the field values that it sends, and the defaults for the others, although the entry keeps them
            // (webhook-log/entries.json steps 18, 19 and 21, live-entry-replacements.json rows 73 and 74).
            const edits = action === "timeEntries.startTimer" ? body : action === "timeEntries.update" ? [{ ...body, id: params.timeEntryId }] : [];
            const sent = row => edits.some(({ id }) => id === row.id) ? { ...row, customFieldValues: byId(edits, row.id).customFields ?? [] } : row;
            return [...replaced.filter(row => row && !runs(row)), ...one].map(row => [name(row), sent(row)]);
        }
        // A reply to a delete can leave out fields; the delivery has the entry as it was.
        case "timeEntries.deleteMany": return one.map(row => [event, byId(before.entries, row.id)]);
        case "projects.update": {
            const steps = [];
            let stage = byId(before.projects, params.projectId);
            for (const [key, rate] of [["hourlyRate", "BILLABLE_RATE_UPDATED"], ["costRate", "COST_RATE_UPDATED"]]) {
                if (!body[key] || (amountOf(stage[key]) ?? 0) === (amountOf(response[key]) ?? 0)) continue;
                // Clockify saves and reports each changed rate first, and the other fields last.
                stage = { ...stage, [key]: response[key] };
                steps.push([event, stage], [rate, stage]);
            }
            return [...steps, [event, response]];
        }
        case "projects.updateUserHourlyRate":
        case "projects.updateUserCostRate": return [["PROJECT_UPDATED", response], [event, response]];
        case "projects.delete":
            return [[event, response], ...before.tasks.filter(task => task.projectId === params.projectId).map(task => ["TASK_DELETED", task])];
        // Recorded: the first part keeps the ID. The last two events came within 2 to 19 ms, for a running timer the other way round.
        case "timeEntries.split": {
            const [first, second] = one, split = [event, first], added = ["NEW_TIME_ENTRY", second];
            return [["TIME_ENTRY_UPDATED", first], ...(second.timeInterval.end ? [split, added] : [added, split])];
        }
        case "timeEntries.restore": return [[event, response], ["NEW_TIME_ENTRY", response]];
        // The reply to a new status is empty.
        case "invoices.updateStatus": return [[event, { id: params.invoiceId }]];
        case "balances.update": return (body?.userIds ?? []).map(userId => [event, { userId }]);
        // An assignment that was published before gets no event (measured 2026-12-23).
        case "scheduling.publish": return local.state.assignments.filter(row => row.published && before.drafts.has(row.id)).map(row => [event, row]);
        // The reply leaves out who asked, and the balance.
        case "timeOff.withdraw": return [[event, byId(before.timeOffRequests, response.id)]];
        case "timeOff.changeTimeOffRequestStatus": {
            const request = byId(local.state.timeOffRequests, response.id);
            if (body.status !== "REJECTED") return [[event, request]];
            // Recorded: the delivery of a rejection has the note of the decision. No recorded reply shows one.
            return [["TIME_OFF_REQUEST_REJECTED", { ...request, status: { ...request.status, note: body.note ?? null } }]];
        }
        // The reply is the workspace.
        case "workspaces.updateUserStatus": return [[body.status === "INACTIVE" ? "USER_DEACTIVATED_ON_WORKSPACE" : event, findUser(local, params.userId)]];
        case "workspaces.addUser":
        case "workspaces.addLimitedUsers": return [[event, response]];
        default: return one.map(row => [event, row]);
    }
}

/** The writes that a recording shows without a delivery (spec/evidence/webhook-log). */
const silent = new Set(["invoiceItems.create", "invoices.delete", "timeEntries.markInvoiced"]);
/** The events that no recording shows for these changes. The twin sends them by the rule of another route of the same record. */
const borrowed = {
    "timeOff.submitForUser": ["TIME_OFF_REQUESTED"], "timeEntries.createForUser": ["NEW_TIMER_STARTED", "TIMER_STOPPED"],
    "timeEntries.startTimer": ["TIMER_STOPPED"],
};

/** The requests that a change can alter. An approval request changes in place, so these show its new state afterwards. */
const pendingRequests = state => state.approvals.filter(({ status }) => status?.state === "PENDING");

/** What no recorded delivery shows of an approval request: `pending` are the requests from before the change. */
function approvalGaps(local, action, change, pending) {
    if (!action.startsWith("approvals.")) {
        return pending.some(({ status }) => status.state === "WITHDRAWN_SUBMISSION") ? [["APPROVAL_REQUEST_STATUS_UPDATED",
            "No recording shows whether Clockify sends this event when it withdraws a request itself, with its last record. The twin sent none."]] : [];
    }
    return change.flatMap(([event, { id }]) => {
        const request = byId(local.state.approvals, id), { entries, expenses } = heldRecords(request, local.state), gaps = [];
        if (expenses.length || requestView(request, local).type !== "TIMESHEET_AND_EXPENSE") {
            gaps.push([event, "No recording holds a delivery of an approval request with expenses, or of one for the time or the expenses alone. The twin left the expenses out."]);
        }
        if (entries.some(({ projectId }) => !projectId)) {
            gaps.push([event, "No recording holds a delivery of an approval request that has an entry without a project. The twin sent the project ID null."]);
        }
        if (action === "approvals.submit" && pending.includes(request)) {
            gaps.push([event, "No recording shows which event a second submission of a week raises. The twin sent this one."]);
        }
        return gaps;
    });
}

/** What the approval request of the week holds after a change that no recording makes in such a week. */
const restored = "No recording restores a record in the week of an approval request. In the twin the request holds it again if it held it before.";
const heldAfter = {
    "timeEntries.restore": restored, "expenses.restore": restored,
    "timeEntries.split": "No recording splits an entry in the week of an approval request. In the twin the second part is a later entry, which the request does not hold.",
};

/**
 * Says what no recorded delivery has: the events of a change that no recording shows, the rate of an entry whose task has one,
 * the approval status of an entry, what approvalGaps and heldAfter name, an invoice with a discount, a tax or an imported line, and an
 * administrator who is not active among the recipients of a time-off request.
 */
function noteGaps(local, hooks, action, change, pending) {
    const note = (event, reason) => local.invented.set([event, action, reason].join(" "), { event, change: action, reason });
    if (hooks.length && !events[action] && !silent.has(action)) {
        note(null, "No recording shows which events this change raises. The twin sent none.");
    }
    for (const [event, reason] of approvalGaps(local, action, change, pending)) if (hooks.some(hook => hook.event === event)) note(event, reason);
    for (const [event, { id }] of action.startsWith("invoices.") ? change : []) {
        const { discount, tax, tax2, items } = byId(local.state.invoices, id);
        const imported = items?.some(item => item.timeEntryIds?.length || item.expenseIds?.length);
        if ((discount || tax || tax2 || imported) && hooks.some(hook => hook.event === event)) {
            note(event, "No recording holds a delivery of an invoice with a discount, a tax or an imported line. The twin gave them as a read does.");
        }
    }
    for (const [event, row] of change) {
        // The project that the delivery shows: the changed one, or that of the entry. The new rate of a member comes with the membership alone.
        const project = action.startsWith("timeEntries.") ? byId(local.state.projects, row.projectId) :
            action.startsWith("projects.") && event !== "TASK_DELETED" && !(action.startsWith("projects.updateUser") && event !== "PROJECT_UPDATED") ? row : undefined;
        const { timeEstimate, budgetEstimate } = project ? projectFields(project, local) : {};
        if ((fromTasks(timeEstimate) || fromTasks(budgetEstimate)) && hooks.some(hook => hook.event === event)) {
            note(event, "No recording holds a delivery with a project whose estimate comes from its tasks. The estimate in this one is made up.");
        }
    }
    if (heldAfter[action] && change.some(([, row]) => inSubmittedWeek(row, local.state))) note(null, heldAfter[action]);
    if (action.startsWith("timeOff.") && administrators(local).some(user => !isActive(user, local))) {
        for (const [event] of change) {
            if (event !== "TIME_OFF_REQUEST_WITHDRAWN" && hooks.some(hook => hook.event === event)) {
                note(event, "No recording shows whether an administrator who is not active in the workspace is a recipient. The twin left them out.");
            }
        }
    }
    if (!action.startsWith("timeEntries.")) return;
    for (const [name, row] of change) {
        const task = byId(local.state.tasks, row.taskId);
        const rated = ["hourlyRate", "costRate"].filter(key => amountOf(task?.[key]) && (key === "costRate" || row.billable));
        if (name !== "TIME_ENTRY_DELETED" && rated.length && hooks.some(hook => hook.event === name)) {
            note(name, rated.some(key => amountOf(row[key]) === null) ? "No recording shows the rate of an entry whose task has a rate. The twin left the rate of the task out." :
                "No recording holds a delivery of an entry whose task has a rate. The twin gave the rate as a read does.");
        }
        if (inSubmittedWeek(row, local.state) && hooks.some(hook => hook.event === name)) {
            note(name, "No recording holds a delivery of an entry in the week of an approval request. The twin gave no approval status.");
        }
    }
}

function notifications(local, hooks, route, response, body, before) {
    const { action } = route;
    if (/^(?:projects|tasks|tags|clients)\.(?:update|set)/.test(action) && response?.id) {
        local.changedAt.set(response.id, Math.floor(local.now() / 1000) * 1000);
    }
    // A reply shows neither the note of an assignment nor who published it, but a delivery does.
    if (/^scheduling\.(?:createRecurring|updateRecurring|copy)$/.test(action)) {
        const note = action === "scheduling.copy" ? local.unshown.get(route.params.assignmentId)?.note : body.note;
        for (const { id } of response) local.unshown.set(id, { note: note ?? null });
    }
    const change = events[action] ? raised(local, route, response, body, before) : [];
    noteGaps(local, hooks, action, change, before.pending);
    const deliveries = change.flatMap(([event, row]) => hooks.filter(hook => hook.event === event).map(hook => {
        const madeUp = WEBHOOK_PAYLOAD_EVIDENCE[event] !== "recorded";
        if (madeUp || borrowed[action]?.includes(event)) {
            local.invented.set(event + " " + action, { event, change: action, reason: madeUp ?
                "No recording holds a body that Clockify sent for " + event + ". The twin sent one that it made up." :
                "No recording shows " + event + " for this change. The twin sent it by the rule of another route." });
        }
        return { hook, payload: JSON.stringify(eventPayload(local, event, route, row, body, before)) };
    }));
    // Recorded: the publish delivery itself names no publisher yet.
    if (action === "scheduling.publish") {
        for (const [, { id }] of change) local.unshown.set(id, { ...local.unshown.get(id), publishedBy: local.userId });
    }
    return deliveries;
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
    const receiverApi = receiver(options, () => local.requests.at(-1));
    const registrations = list(manifest.webhooks ?? [], maxWebhooks, "webhooks").map(({ event, path }) => {
        receiverApi.url(path);
        if (!CLOCKIFY_WEBHOOK_EVENT_NAMES.includes(event)) throw new TypeError("Unknown webhook event.");
        return { event, path };
    });
    let urls = services(options.serviceOrigin === undefined ? serviceOrigin(region, developer) : localServices(options));
    let commit, holderOf, records;
    const trash = new Map(), changedAt = new Map(), unshown = new Map(), invented = new Map();
    /** Notes a delivery that depends on a state of the add-on that no recording shows, once for each event and change. */
    const note = (event, change, reason) => invented.set([event, change, reason].join(" "), { event, change, reason });
    const local = createClockifyEmulator({ ...options, region: "global", tokenType: "apiKey" }, {
        operationPath: servicePath, refusal, exchange, send,
        ownUser: id => id === addonUserId,
        installation: token => tokens.read(token)?.kind === "installation",
        bearer: token => tokens.read(token)?.bearer,
        notifications(hooks, route, ...change) {
            const context = { ...local, changedAt, unshown, invented }, when = unusual(installation);
            if (!when) return notifications(context, hooks, route, ...change);
            // The twin sends an event while it has the status ACTIVE. No recording shows that Clockify does, or that it sends none in the other states.
            const active = status === "ACTIVE", noted = new Map(), due = notifications({ ...context, invented: noted }, installation.hooks, route, ...change);
            // What a body has matters only when it was sent. A note without an event is about the change itself.
            for (const [name, item] of noted) if (active || item.event === null) invented.set(name, item);
            for (const { hook } of due) note(hook.event, route.action, `No recording shows an event ${when}. The twin sent ${active ? "it" : "none"}.`);
            return active ? due : [];
        },
        /** A delivery that was due when its add-on took none any more. */
        cancelled(hook) {
            const removed = installation.removed || !installation.hooks.includes(hook);
            note(hook.event, removed ? "DELETED" : "STATUS_CHANGED",
                `No recording shows what Clockify does with a delivery that is due ${removed ? removedAddon : unusual(installation)}. The twin cancelled it.`);
        },
        connect(deliver, holder, stored) {
            commit = deliver;
            holderOf = holder;
            records = stored;
        },
        /** The state that a write is about to change, with the IDs of the entries that its request names. A write replaces a stored record and never edits it. */
        snapshot({ action, params }, touched) {
            const { entries, expenses, projects, tasks, timeOffRequests, assignments } = local.state;
            const removed = action === "expenses.delete" ? [byId(expenses, params.expenseId)] :
                ["timeEntries.delete", "timeEntries.deleteMany"].includes(action) ? touched.map(id => byId(entries, id)) : [];
            // Clockify keeps a deleted entry or expense where the user can restore it.
            for (const row of removed) if (row) trash.set(row.id, structuredClone(row));
            return { removed: removed[0], entries: [...entries], projects: [...projects], tasks: [...tasks], timeOffRequests: [...timeOffRequests],
                drafts: new Set(assignments.filter(row => row.published === false).map(({ id }) => id)), pending: pendingRequests(local.state) };
        },
        discovery: path => path === jwksPath ? Response.json(tokens.jwks) : undefined,
        get subscriptions() { return status === "ACTIVE" ? installation.hooks : []; },
    });
    const { workspaceId, userId } = local;
    const ids = { workspaceId, addonId };
    const epoch = local.now();
    const seconds = () => Math.floor((Date.now() + local.now() - epoch) / 1000);
    const ttlOf = kind => tokenTtlSeconds ?? (kind === "viewer" ? viewerTtlSeconds : installationTtlSeconds);
    const tokens = signer(() => ({ ...ids, iss: issuer, sub: key, type: "addon" }), seconds, ttlOf, options.ownKeyPair);
    // The installation token names the add-on's own user, not the person who installed it (measured).
    const addonUserId = randomBytes(idBytes).toString("hex");
    // A request with it acts as the workspace owner all the same: a request that it rejected names the owner, as with the owner's
    // API key (addon-tokens-approvals.json rows 149 and 16). The owner had also
    // installed that add-on, so the recording does not tell the owner from the person who installs.
    const installationToken = owner => tokens.jwt("installation", { ...signedServices(urls), user: addonUserId }, { role: "owner" }, owner);
    function issueInstallation() {
        const paths = new Map();
        const hooks = registrations.map(({ event, path }) => {
            if (!paths.has(path)) paths.set(path, { path, webhookType: "ADDON", authToken: tokens.jwt("signature") });
            return { kind: "addon", id: randomUUID(), event, path };
        });
        // `calls` are the INSTALLED calls that the add-on has not answered yet, and `failed` says that its last answer was an error.
        const issued = { paths, hooks, calls: new Set(), failed: false, removed: false };
        return Object.assign(issued, { authToken: installationToken(issued) });
    }
    let installation = issueInstallation();
    // A new host is an add-on that was installed before.
    let status = "ACTIVE";

    /** The words for the state of an installation, or undefined for one that is installed and active: the only one whose user tokens and events are recorded. */
    const unusual = own => own.calls.size ? "while the add-on handles INSTALLED" : own.removed ? removedAddon : own.failed ? failedInstall :
        own !== installation || status === "DELETED" ? removedAddon : status === "INACTIVE" ? "while the add-on is inactive" : undefined;

    /**
     * The answer to a token that does not work now. Its own installation decides, and not the current one. A removal ends the
     * installation token for good, and the next installation gets another one (addon-token.json, `reinstall`). Clockify activates the token when the
     * add-on has answered INSTALLED, and ends it before it sends STATUS_CHANGED to INACTIVE or DELETED (addon-installation-token.json, `lifecycle`).
     * That recording is held out, and no readable one shows the answer before the answer to INSTALLED or while the add-on is inactive. It stays because
     * add-ons depend on it: a job that starts on INSTALLED waits while it gets code 4017.
     */
    function closed({ kind, installation: own }) {
        const when = unusual(own);
        if (!when) return undefined;
        return kind === "installation" && when !== failedInstall ? invalidToken : { parameter: "header.X-Addon-Token",
            reason: `The twin has no rule for the answer to ${kind === "installation" ? "the installation token" : "a user token"} ${when}.` };
    }

    function refusal(token, action, { query }) {
        if (token === null) return;
        const credential = tokens.read(token);
        if (!credential) return invalidToken;
        const { kind, bearer } = credential, inactive = closed(credential);
        if (inactive) return inactive;
        if (bearer.addonUser && action !== "users.getCurrentUser") {
            return { reason: "Only the current user was read with a user token of the add-on's own user." };
        }
        const message = scopeRefusal(action, scopes, ids.addonId);
        if (message && kind === "viewer" && permissions.get(action).status !== "unreachable") {
            // The owner and a member get the answer of the installation token, but the member meets the refusal of the role first on invoices.
            if (!["owner", "member"].includes(bearer.role) || !scopedReads.includes(action)) {
                return { reason: "The manifest lacks the scope " + permissions.get(action).scope + ". The twin has no rule for the answer of this operation to the user token of the role " +
                    bearer.role + " then.", parameter: "header.X-Addon-Token" };
            }
            if (bearer.role === "member" && action === "invoices.list") return denied;
        } else if (message && permissions.get(action).status === "unreachable") {
            if (kind === "viewer" && (action === "workspaces.create" || !(elevated(bearer.role) || plain(bearer.role)))) {
                return { reason: "Clockify closes this operation to add-ons. The twin has no rule for its answer to the user token of the role " +
                    bearer.role + ".", parameter: "role" };
            }
            // Clockify checks the body and the right of the person before the add-on (addon-user-tokens-closed.json, `comparisons`), and the body also for the
            // installation token (addon-scopes-partial.json, `answers` 21, 24 to 26, 61, 104, 115, 118, 157 and 159). These operations need no right.
            // An add-on without any scope got the 401 on all 22 operations (docs/api-behavior.md, "Scope refusals"). No readable recording says whether its
            // requests had the same bodies.
            if (kind === "installation" && !scopes.size) return answer(401, 401, message);
            const open = ["workspaces.list", "templateDeprecated.getTemplates", "templateDeprecated.getTemplate"].includes(action);
            return { ...answer(401, 401, message), closed: !open };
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

    /** POST {backendUrl}/addon/user/{userId}/token: turns the installation token into the user token of one person. */
    function exchange({ method, path }, headers) {
        const [match, unversioned, id] = method === "POST" && exchangePath.exec(path) || [];
        if (!match) return;
        if (!unversioned) return answer(404, 3000, `No static resource v1/addon/user/${id}/token.`);
        const token = headers.get("X-Addon-Token");
        const apiKey = headers.get("X-Api-Key");
        // Recorded without a credential, and with an API key beside the installation token or a user token (addon-user-tokens-closed.json, `exchange` 4 and 5).
        if ((token === null) === (apiKey === null)) return answer(401, 1000, "Multiple or none auth tokens present");
        if (token === null) return denied;
        const credential = tokens.read(token), caller = credential?.bearer;
        if (!caller) return invalidToken;
        const inactive = closed(credential);
        if (inactive) return inactive;
        if (caller.addonUser || !(elevated(caller.role) || plain(caller.role))) {
            return { reason: "No recording shows this exchange with the user token of " + (caller.addonUser ? "the add-on's own user." : "a " + caller.role + ".") };
        }
        if (!elevated(caller.role)) return denied;
        if (id === addonUserId) {
            return { status: 200, text: tokens.jwt("viewer", { ...signedServices(urls), user: id, workspaceRole: "REGULAR_USER" },
                { role: "owner", addonUser: true }, installation) };
        }
        if (!local.state.users.some(user => user.id === id)) {
            // Recorded for an ID that nobody has, for a person's ID in upper case, and for 24 times the letter z (addon-user-tokens-closed.json, `exchange` 6 and 7).
            const malformed = malformedId(id, "path.userId");
            return malformed?.why ?? answer(400, 501, malformed?.message ?? "User doesn't belong to Workspace");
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
        const signature = tokens.jwt("signature"), message = JSON.stringify({ ...ids, ...payload });
        const send = () => receiverApi.post(path, message, { traceparent: traceparent(signature), "user-agent": lifecycleAgent, "x-addon-lifecycle-token": signature });
        switch (type) {
            case "SETTINGS_UPDATED": return send();
            case "STATUS_CHANGED":
                if (status !== "DELETED") status = payload.status;
                for (const call of target.calls) call.status = payload.status;
                return send();
            case "DELETED":
                status = "DELETED";
                target.removed = true;
                return send();
            case "INSTALLED": {
                // `status` is the last STATUS_CHANGED that goes out while the add-on handles this call.
                const call = {};
                target.calls.add(call);
                target.failed = false;
                let result;
                try {
                    result = await send();
                    return result;
                } finally {
                    target.calls.delete(call);
                    target.failed = !result?.ok;
                    // The add-on can be removed before it answers.
                    if (result?.ok && target === installation && !target.removed && tokens.read(target.authToken)) {
                        // The answer does not undo an INACTIVE that went out after the call.
                        if (call.status !== "INACTIVE") status = "ACTIVE";
                        else if (status === "DELETED") status = "INACTIVE";
                    }
                }
            }
            default: return assertNever(type);
        }
    }

    // The owner's component token on developer.clockify.me carried no timezone claim (measured 2026-12-20), so the
    // twin signs one only when a caller asks for it; the workspace time zone stays in the caller's profile.
    function viewerToken({ theme = "DEFAULT", language = "EN", timezone, ...viewer } = {}) {
        const { user, role } = viewerOf(viewer);
        return tokens.jwt("viewer", { ...signedServices(urls), user, workspaceRole: roleClaims[role] ?? "REGULAR_USER", theme, language,
            ...(timezone !== undefined && { timezone }) }, { user, role }, installation);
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
        const { state } = local, { view, journal, nextId: newId } = records;
        const at = new Date(local.now()).toISOString();
        const known = (row, what) => {
            if (!row) throw new TypeError(`Unknown ${what}.`);
            return row;
        };
        const member = id => known(state.users.find(user => user.id === id), "user");
        const caller = member(userId);
        followPeriod(state, local.workspace);
        keepSubmissions(state);
        const pending = pendingRequests(state);
        const one = (value, allowed, what) => {
            if (!allowed.includes(value)) throw new TypeError(`Supply ${what}: ${allowed.join(" or ")}.`);
            return value;
        };
        // What the request of the API with this name does for the person. act() checks no role.
        const asRequest = (action, params, body, person) => {
            const [answer, unknown] = explained(() => approvals(action, { params, query: {}, body }, { ...local, userId: person, role: "owner", nextId: newId, now: local.now() }));
            if (typeof answer?.body !== "function") throw new TypeError(answer?.body?.message ?? unknown.reason);
            return answer.body();
        };
        let row;
        switch (change) {
            case "approvals.submit": {
                const owner = member(input.userId ?? userId), [person, unknown] = explained(() => approvalPeriods(local.workspace) && approvalPerson(owner.id, state));
                if (!person) throw new TypeError(unknown.reason);
                const { time: period, expenses } = approvalPeriods(local.workspace);
                // The person's own period that holds this moment (reads-role-admin-nulls.json row 7: Sunday 22:00 UTC, two hours east of UTC).
                const { periodStart } = approvalPeriod(zonedWallClock(new Date(input.start ?? local.now()).toISOString(), person.timeZone).slice(0, 10), person, period);
                // While the expenses have another period, a person's own request has to be for the time alone (live-approval-months.json rows 41 and 44).
                row = period === expenses ? asRequest(change, {}, { periodStart, period }, owner.id) :
                    asRequest("approvals.submitWithType", { type: "TIMESHEET" }, { periodStart, period }, owner.id);
                break;
            }
            case "approvals.updateStatus":
                row = known(state.approvals.find(item => item.id === input.approvalRequestId), "approval request");
                if (input.state === "WITHDRAWN_SUBMISSION" && (row.owner?.userId !== userId || row.status?.state !== "PENDING")) {
                    throw new TypeError("Only the owner withdraws a submission, while it is pending.");
                }
                one(input.state, ["APPROVED", "REJECTED", "WITHDRAWN_APPROVAL", "WITHDRAWN_SUBMISSION"], "a state");
                row = asRequest(change, { approvalRequestId: row.id }, { state: input.state, note: input.note }, userId);
                break;
            case "timeOff.changeTimeOffRequestStatus":
            case "timeOff.update":
            case "timeOff.start":
                row = known(state.timeOffRequests.find(item => item.id === input.requestId), "time-off request");
                if (change === "timeOff.update") {
                    const [moved, unknown] = input.period ? explained(() => movedRequest(row, input.period, local)) : [{}];
                    if (!moved) throw new TypeError(unknown.reason);
                    if (input.period) note(null, change, "No recording shows how Clockify counts the number of days of an edited request. The twin counted them as for a new request.");
                    if (input.note !== undefined) row.note = String(input.note);
                    Object.assign(row, moved, { updatedAt: at, updatedBy: userId });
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
                        status: limited ? "LIMITED" : "PENDING_EMAIL_VERIFICATION", roles: [], settings: { timeZone: "UTC" },
                        ...(!limited && { memberships: [{ ...activeMembership(local.workspaceId, id, "WORKSPACE"), membershipStatus: "PENDING" }] }) };
                });
                state.users.push(...row);
                break;
            }
            case "workspaces.joinUser":
            case "workspaces.updateUserStatus": {
                const joins = change === "workspaces.joinUser";
                row = member(input.userId);
                if (row.id === userId) throw new TypeError("Choose another member than the caller.");
                if (joins) row.status = "ACTIVE";
                setMembershipStatus(row, joins ? "ACTIVE" : one(input.status, ["ACTIVE", "INACTIVE"], "a status"), local);
                break;
            }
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
                if (table === "expenses") state.expenses.push(row);
                else {
                    view.writeUnlisted(table, id, row);
                    journal.push({ table, id, at: local.now(), kind: "restored" });
                }
                break;
            }
            case "timeEntries.split": {
                const entry = known(state.entries.find(item => item.id === input.timeEntryId), "time entry");
                const { start, end, timeZone } = entry.timeInterval;
                // The page splits a running timer too: it ends at the cut, and the new entry runs on.
                const from = Date.parse(start), to = end ? Date.parse(end) : local.now();
                const cut = input.at === undefined ? Math.floor((from + to) / 2000) * 1000 : Date.parse(input.at);
                if (!(cut > from && cut < to)) throw new TypeError("Split an entry inside its interval, or a running one before now.");
                const iso = ms => new Date(ms).toISOString().replace(".000Z", "Z");
                const part = (first, last) => ({ start: first, end: last ?? null, duration: last ? isoDuration(first, last) : null, ...(timeZone && { timeZone }) });
                row = [{ ...entry, timeInterval: part(start, iso(cut)) }, { ...structuredClone(entry), id: newId(), timeInterval: part(iso(cut), end) }];
                for (const half of row) view.write("entries", half.id, half);
                break;
            }
            default: return assertNever(change);
        }
        keepSubmissions(state);
        const record = structuredClone(row);
        if (change === "workspaces.changeUserEmail") delete row.oldEmail;
        await commit({ action: change, params: input }, record, input, { pending });
        return { change, record };
    }

    /** What this twin could not base on a recording, each thing once: the requests it refused, and the deliveries it made up or left out. */
    function unrecorded() {
        const refused = new Map(local.requests.filter(({ refusal }) => refusal).map(({ refusal }) => [JSON.stringify(refusal), refusal]));
        return [...[...refused.values()].map(refusal => ({ kind: "request", ...refusal })),
            ...[...invented.values()].map(delivery => ({ kind: "delivery", ...delivery }))];
    }

    return {
        ...local, unrecorded, addonUserId, publicKeyPem: tokens.publicKeyPem, sendLifecycle, sendComponent, sendFromComponent, sendWebhook, act,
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
            installation.authToken = installationToken(installation);
            return url;
        },
    };
}
