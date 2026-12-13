import { roleMatrix, lockProfile } from "./fixtures.mjs";
import { createMockClockifyServer, MOCK_ROLE_FIXTURES as FX, MOCK_ROLES } from "./mock-clockify-server.mjs";

export const SCENARIO_NAMES = Object.freeze([
    ...MOCK_ROLES, "dst", "approved", "locked", "multiple-currencies", "archived", "required-custom-fields",
]);

const id = (suffix) => suffix.padStart(24, "0");
const iso = (ms) => new Date(ms).toISOString().replace(".000Z", "Z");

// Only combinations observed by scripts/live/elevation-rounding.mjs.
const roundingProfiles = new Map([
    ["nearest-10", { round: "Round to nearest", minutes: "10" }],
    ["nearest-15", { round: "Round to nearest", minutes: "15" }],
    ["up-15", { round: "Round up to", minutes: "15" }],
    ["down-15", { round: "Round down to", minutes: "15" }],
]);

// Synthetic samples only. LINK values are strings and are never fetched.
const fieldChoices = ["Alpha", "Beta"];
const fieldExamples = new Map([
    ["TXT", "Sample"],
    ["NUMBER", 173],
    ["LINK", "https://example.invalid/entry"],
    ["DROPDOWN_SINGLE", fieldChoices[0]],
    ["DROPDOWN_MULTIPLE", fieldChoices],
    ["CHECKBOX", true],
]);

// Snapshots from capabilities-fields-{locked,automatic}. The exact cassettes
// and all role outcomes are checked in test/lock-schedules.test.mjs. Never
// roll a cutoff forward from the seed clock or assume a fixed UTC offset.
const lockSchedules = new Map([
    ["fixed", { lockTimeEntries: "2026-12-12T08:00:00Z" }],
    ["weekly", { lockTimeEntries: "2026-12-07T08:00:00Z", type: "WEEKLY", period: "MONTHS", adminFirst: true }],
    ["monthly", { lockTimeEntries: "2026-12-01T08:00:00Z", type: "MONTHLY", period: "MONTHS", adminFirst: true }],
    ["older-than-months", { lockTimeEntries: "2026-06-12T07:00:00Z", type: "OLDER_THAN", period: "MONTHS" }],
    ["older-than-weeks", { lockTimeEntries: "2026-10-31T07:00:00Z", type: "OLDER_THAN", period: "WEEKS", adminFirst: true }],
    ["older-than-days", { lockTimeEntries: "2026-12-07T08:00:00Z", type: "OLDER_THAN", period: "DAYS" }],
]);

function lockSnapshot(name, selected, profile, rounding) {
    if (name === undefined) return undefined;
    const control = lockSchedules.get(name);
    if (!control || !selected.has("locked") || profile !== "a" || rounding ||
        [...selected].some((scenario) => scenario !== "locked" && !MOCK_ROLES.includes(scenario))) {
        throw new TypeError("Use a recorded lockSchedule with only the locked scenario and a role.");
    }
    const settings = structuredClone(lockProfile);
    settings.lockTimeEntries = control.lockTimeEntries;
    if (control.adminFirst) settings.approvalSettings.approvalRoles = ["ADMIN", "TEAM_MANAGER"];
    if (control.type) settings.automaticLock = {
        type: control.type, changeDay: "WEDNESDAY", firstDay: "MONDAY", dayOfMonth: 6,
        olderThanPeriod: control.period, olderThanValue: 6,
    };
    return settings;
}

// The existing role mock checks approval ranges by owner and instant. Reuse that behavior.
// The fixture is synthetic. Profile a measured code 4005 on member and owner updates and a member delete.
function approveOwnWeek(mock, own) {
    const firstDay = mock.workspace.workspaceSettings.weekStart;
    const day = new Date(own.timeInterval.start);
    day.setUTCHours(0, 0, 0, 0);
    day.setUTCDate(day.getUTCDate() - (day.getUTCDay() + (firstDay === "MONDAY" ? 6 : 0)) % 7);
    mock.state.approvals.push({
        id: id("1302"), workspaceId: mock.workspaceId, type: "TIMESHEET",
        dateRange: { start: iso(day.getTime()), end: iso(day.getTime() + 7 * 86_400_000 - 1000) },
        owner: { userId: mock.userId, userName: mock.state.users[0].name, timeZone: "UTC", startOfWeek: firstDay },
        status: { state: "APPROVED" },
    });
}

// Synthetic billable hours, in minor units per OpenapiRateDto. No exchange rate or report amount is assumed.
function addCurrencies(mock, own) {
    const { clients, projects, entries } = mock.state;
    const [usd] = mock.workspace.currencies;
    const eur = { id: id("1502"), code: "EUR", isDefault: false };
    mock.workspace.currencies.push(eur);
    clients.push({ ...structuredClone(clients[0]), id: id("d02"), name: "Euro client", currencyId: eur.id });
    for (const [index, currency] of [usd, eur].entries()) {
        const client = clients.find((row) => row.currencyId === currency.id && !row.archived);
        const hourlyRate = { amount: index === 0 ? 10_000 : 7_500, currency: currency.code };
        const projectId = id("a0" + (5 + index));
        projects.push({
            ...structuredClone(projects[0]), id: projectId, name: currency.code + " support",
            public: true, memberships: [], billable: true, hourlyRate, clientId: client.id, clientName: client.name,
        });
        const start = Date.UTC(2026, 11, 14, 12 + index);
        entries.push({
            ...structuredClone(own), id: id("120" + (7 + index)), description: "Currency " + currency.code,
            projectId, taskId: null, billable: true, hourlyRate: { ...hourlyRate },
            timeInterval: { start: iso(start), end: iso(start + 3_600_000), duration: "PT1H" },
        });
    }
}

// Append independent wire-shaped fixtures. Generated IDs use a namespace separate from role-mode writes.
function appendSeed(mock, seed) {
    const { projects, clients, tags, entries, customFields } = mock.state;
    const tables = { projects, clients, tags, entries, tasks: mock.tasks, customFields };
    if (!seed || typeof seed !== "object" || Array.isArray(seed)) throw new TypeError("Expected a seed object.");
    for (const [key, inputs] of Object.entries(seed)) {
        if (!Object.hasOwn(tables, key) || !Array.isArray(inputs)) throw new TypeError("Unknown or invalid seed collection " + key);
        const rows = tables[key];
        const ids = new Set(rows.map((row) => row.id));
        for (const input of inputs) {
            if (!input || typeof input !== "object" || Array.isArray(input)) throw new TypeError("Expected a seed record.");
            const row = structuredClone(input);
            row.id ??= "e" + Object.keys(tables).indexOf(key) + rows.length.toString(16).padStart(22, "0");
            if (typeof row.id !== "string" || !row.id || ids.has(row.id)) throw new TypeError("Missing or duplicate seed ID in " + key);
            ids.add(row.id);
            if (row.workspaceId !== undefined && row.workspaceId !== mock.workspaceId) throw new TypeError("Seed workspace ID mismatch.");
            if (key !== "tasks") row.workspaceId = mock.workspaceId;
            if (key === "entries") {
                if (!Number.isFinite(Date.parse(row.timeInterval?.start))) throw new TypeError("Seed entries need timeInterval.start.");
                row.userId ??= mock.userId;
                row.description ??= "";
            }
            if (key === "projects" || key === "clients" || key === "tags") row.archived ??= false;
            rows.push(row);
        }
    }
}

/**
 * Build a fresh, unstarted server with deterministic fixtures. No credentials or network calls.
 * Role permissions come from the role matrix. Scenario rows and combinations are test data.
 */
export function seedWorkspace({
    role, profile = "a", scenarios = [], reportRounding, lockSchedule, customFieldType,
    now = "2026-12-16T12:00:00Z", workspaceId = id("1"), userId = id("2"), seed = {},
} = {}) {
    const rounding = roundingProfiles.get(reportRounding);
    if (reportRounding !== undefined && !rounding) throw new TypeError("Unknown report rounding profile.");
    if (!Array.isArray(scenarios) || scenarios.some((name) => !SCENARIO_NAMES.includes(name))) {
        throw new TypeError("Unknown scenario. Use " + SCENARIO_NAMES.join(", "));
    }
    const selected = new Set(scenarios);
    const snapshot = lockSnapshot(lockSchedule, selected, profile, rounding);
    const roles = MOCK_ROLES.filter((name) => selected.has(name) || name === role);
    if (roles.length > 1) throw new TypeError("Choose one role per workspace.");
    role ??= roles[0] ?? "owner";
    if (typeof now !== "string" || !/^\d{4}-\d\d-\d\d(?:T.*(?:Z|[+-]\d\d:\d\d))?$/.test(now) ||
        !Number.isFinite(Date.parse(now)) || new Date(now.slice(0, 10)).toISOString().slice(0, 10) !== now.slice(0, 10)) {
        throw new TypeError("Use a UTC date or a timestamp with an explicit offset for now.");
    }
    if (![workspaceId, userId].every((value) => typeof value === "string" && value.trim())) {
        throw new TypeError("workspaceId and userId must be non-empty strings.");
    }
    if (userId === FX.otherUserId) throw new TypeError("userId conflicts with the other role fixture.");
    const locked = selected.has("locked");
    const archived = selected.has("archived");
    const dst = selected.has("dst");
    const required = selected.has("required-custom-fields");
    const fieldControl = required && profile === "a" && !rounding &&
        [...selected].every((name) => name === "required-custom-fields" || MOCK_ROLES.includes(name));
    if (customFieldType !== undefined && (!fieldControl || !fieldExamples.has(customFieldType))) {
        throw new TypeError("Use a measured customFieldType with only the required-custom-fields scenario and a role.");
    }
    // Only the standalone scenario models the four-role entry-field captures.
    // Preserve the historical behavior of composed fixtures.
    const entryField = fieldControl ? {
        type: customFieldType ?? "TXT", settings: { ...structuredClone(lockProfile), lockTimeEntries: null },
        allowedValues: customFieldType?.startsWith("DROPDOWN_") ? fieldChoices : [],
    } : undefined;
    // Unlike historical profile a, both December 13 elevation settings probes allowed a completed own entry
    // without a project. Keep the replacement local to these scenarios and to this role and profile.
    const matrix = !snapshot && (locked || archived) ? { ...roleMatrix, rows: [
        ...roleMatrix.rows, { role, profile, case: "entry.create_past_without_project", status: 201, code: null },
    ] } : roleMatrix;
    const mock = createMockClockifyServer({
        workspaceId, userId, roleProfile: { role, profile, now, matrix, lockSnapshot: snapshot, entryField }, exactLastPage: true,
        userTimeZone: dst ? "America/Los_Angeles" : "UTC", entryListWindow: dst ? "user_wall_clock" : "instant",
    });
    const { state, workspace } = mock;
    state.scenarios = Object.freeze([...selected]);
    const own = state.entries.find((row) => row.id === FX.entries.own.id);
    if (!snapshot && (locked || archived || required)) {
        // capabilities-baseline-20261213022839566 differs from capabilities-locked-20261213022453367
        // only in the cutoff. Restore in place because role mode retains the original settings reference.
        Object.assign(workspace.workspaceSettings, structuredClone(lockProfile));
        if (!locked) workspace.workspaceSettings.lockTimeEntries = null;
    }
    if (dst) {
        // Both elapsed intervals were checked across four roles in intent-dst-20261213080659368.
        state.entries.push(
            { ...structuredClone(own), id: id("1203"), description: "DST spring forward",
                timeInterval: { start: "2026-03-08T09:30:00Z", end: "2026-03-08T11:30:00Z", duration: "PT2H" } },
            { ...structuredClone(own), id: id("1204"), description: "DST fall back",
                timeInterval: { start: "2026-11-01T08:30:00Z", end: "2026-11-01T09:30:00Z", duration: "PT1H" } },
        );
    }
    if (selected.has("approved")) approveOwnWeek(mock, own);
    if (snapshot) {
        // One-minute controls exactly two minutes before, at, and two minutes
        // after the recorded cutoff. All use the active public project.
        const cutoff = Date.parse(snapshot.lockTimeEntries);
        for (const [suffix, label, offset] of [["1205", "Before", -2], ["1209", "At", 0], ["1206", "After", 2]]) {
            const start = cutoff + offset * 60000;
            state.entries.push({
                ...structuredClone(own), id: id(suffix), description: label + " cutoff", isLocked: start < cutoff,
                projectId: FX.projects.public.id, taskId: null,
                timeInterval: { start: iso(start), end: iso(start + 60000), duration: "PT1M" },
            });
        }
    } else if (locked) {
        state.entries.push(
            { ...structuredClone(own), id: id("1205"), description: "Before cutoff", projectId: null, taskId: null,
                timeInterval: { start: "2026-01-15T10:00:00Z", end: "2026-01-15T10:01:00Z", duration: "PT1M" } },
            { ...structuredClone(own), id: id("1206"), description: "After cutoff", projectId: null, taskId: null,
                timeInterval: { start: "2026-12-14T08:00:00Z", end: "2026-12-14T08:01:00Z", duration: "PT1M" } },
        );
    }
    if (archived) {
        const project = state.projects.find((row) => row.id === FX.projects.public.id);
        state.projects.push({ ...structuredClone(project), id: id("a04"), name: "Archived Project", memberships: [], archived: true });
        state.clients.push({ ...structuredClone(state.clients[0]), id: id("d03"), name: "Archived Client", archived: true });
        state.tags.push({ ...state.tags[0], id: id("c02"), name: "Archived Tag", archived: true });
    }
    if (selected.has("multiple-currencies")) addCurrencies(mock, own);
    if (required) {
        // Synthetic sample values. The raw values of live entries are never recorded.
        const field = state.customFields.find((row) => row.id === FX.customField.id);
        field.required = true;
        field.type = entryField?.type ?? "TXT";
        if (entryField) field.allowedValues = [...entryField.allowedValues];
        if (field.type === "CHECKBOX") field.workspaceDefaultValue = null;
        own.customFieldValues.push({ customFieldId: field.id, sourceType: "WORKSPACE", value: structuredClone(fieldExamples.get(field.type)) });
    }
    if (locked && !snapshot) {
        for (const row of state.entries) row.isLocked = Date.parse(row.timeInterval.start) < Date.parse(lockProfile.lockTimeEntries);
    }
    if (rounding) {
        workspace.workspaceSettings.round = { ...rounding };
        state.reportRounding = reportRounding;
    }
    appendSeed(mock, seed);
    return mock;
}
