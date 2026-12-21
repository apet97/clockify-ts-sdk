import {
    createClockifyEmulator, emulatorEvidence, emulatorSettings, predictClockifyRequest, predictClockifyResponse,
    type ClockifyEmulator, type EmulatorPrediction, type EmulatorRefusal, type EmulatorRefusalBody,
} from "../index.mjs";
import { parseReadAfterWrite, parseTotalVisibility, type ReadAfterWriteSample, type TotalVisibilitySample } from "../emulator.mjs";

const workspace = "demo";
const emulator: ClockifyEmulator = createClockifyEmulator({
    workspaceId: workspace, userId: "actor", role: "team_manager",
    scope: { managerBillableEdit: false, managedUser: true, userId: "target", managerEntryVisibility: "all" },
    settings: { ...emulatorSettings(), forceProjects: true },
    seed: {
        projects: [{ id: "public", archived: false, public: true }],
        memberProfiles: [{ id: "actor", customFieldId: "note", value: "North" }],
        policies: [{ id: "days", name: "Leave", archived: false }], holidays: [], templates: [],
    },
    rateLimit: { limit: 1, windowMs: 1000 }, visibilityDelayMs: { projects: 200 },
    onWebhook: async (request) => new Response(await request.text()),
});
const transport: typeof globalThis.fetch = emulator.fetch;
const call: EmulatorPrediction = predictClockifyRequest(
    { method: "GET", path: "/workspaces/" + workspace + "/projects/public" },
    { workspaceId: workspace, role: emulator.role, settings: emulator.settings, scope: emulator.scope,
        now: new Date(emulator.now()).toISOString() },
);
const http: number | null = call.http;
const confirmed = predictClockifyRequest({ method: "DELETE", path: "/workspaces/demo/time-entries/id" }, {
    workspaceId: workspace, role: "owner", settings: emulator.settings,
    entryReceipt: { method: "GET", status: 200, entry: { id: "id", timeInterval: { start: "2026-12-14T08:00:00Z" } } },
});
const prior: string | undefined = confirmed.entryReceiptSource ?? emulator.requests[0]?.entryReceiptSource;
void prior;
const timing: readonly ReadAfterWriteSample[] = parseReadAfterWrite({});
const aggregate: readonly TotalVisibilitySample[] = parseTotalVisibility({});
const operations: readonly ("create" | "delete")[] = emulatorEvidence().totals.flatMap(
    capture => capture.samples.map(sample => sample.operation),
);
createClockifyEmulator({ totalVisibility: "upper-bound" });
void [aggregate, operations];
// @ts-expect-error Only owner totals were measured.
createClockifyEmulator({ totalVisibility: "actor-upper-bound" });
// @ts-expect-error An aggregate measurement is not a record visibility measurement.
const records: readonly ReadAfterWriteSample[] = aggregate;
void records;
const sources: readonly string[] = emulatorEvidence().timing.map(({ file }) => file);
void [transport, http, timing, sources];

const replay = { recordedSettings: "0.11" } as const;
const recorded = createClockifyEmulator({ ...replay, settings: emulatorSettings(replay), role: "member" });
const format: "0.11" | undefined = recorded.recordedSettings;
const context = { ...replay, settings: recorded.settings, workspaceId: recorded.workspaceId, role: recorded.role };
predictClockifyRequest({ method: "GET", path: "/workspaces/" + context.workspaceId + "/tags" }, context);
predictClockifyResponse("tags.list", { ...context, tokenType: "apiKey", plan: "TRIAL" });
void format;

// @ts-expect-error Current workspace settings need no recording marker.
createClockifyEmulator({ recordedSettings: "0.12" });
// @ts-expect-error A boolean cannot identify a recording format.
emulatorSettings({ recordedSettings: true });
// @ts-expect-error A creation is not a verified read or edit.
createClockifyEmulator({ entryReceipt: { method: "POST", status: 201, entry: { timeInterval: { start: "start" } } } });
// @ts-expect-error An unsupported actor cannot stand in for an observed role.
createClockifyEmulator({ role: "administrator" });
// @ts-expect-error Delays are scoped to measured resources.
createClockifyEmulator({ visibilityDelayMs: { invoices: 50 } });
// @ts-expect-error The receiver must return a Response.
createClockifyEmulator({ onWebhook: () => true });
// @ts-expect-error Unknown evidence has no HTTP status.
const requiredHttp: number = call.http;
void requiredHttp;

declare const user: string & { readonly "@apet97/clockify115/id": "user" };
declare const workspaceId: string & { readonly "@apet97/clockify115/id": "workspace" };
declare function accepts<T>(value: T): void;
const branded = createClockifyEmulator({ workspaceId, userId: user });
accepts<typeof user>(branded.userId);
accepts<typeof user>(branded.fixtures.userId);
accepts<typeof workspaceId>(branded.workspaceId);
accepts<typeof workspaceId>(branded.workspace.id);
// @ts-expect-error A synthetic actor ID has never received the user's brand.
accepts<typeof user>(createClockifyEmulator({ workspaceId }).userId);
// @ts-expect-error A branded user ID cannot identify the workspace.
createClockifyEmulator({ workspaceId: user });

const another = emulator.asUser("another", { settings: emulator.settings, scope: { managerEntryVisibility: "own" } });
emulator.asUser("prior", { settings: recorded.settings, ...replay });
// @ts-expect-error A team manager's relationship needs a specific target.
emulator.asUser("another", { settings: emulator.settings, scope: { managedUser: true } });
const anotherTransport: typeof globalThis.fetch = another.fetch;
const actorId: "another" = another.userId;
void [anotherTransport, actorId];
// @ts-expect-error Each user needs settings as seen by that caller.
emulator.asUser("another", {});
// @ts-expect-error The role comes from the seeded roster.
emulator.asUser("another", { settings: {}, role: "owner" });

// A refusal in the request log names its operation, parameter and reason.
const refusal: EmulatorRefusal | undefined = emulator.requests[0]?.refusal;
const refusedOperation: string | null | undefined = refusal?.operation;
const refusedBody: EmulatorRefusalBody = { code: "emulator_unknown", message: "", operation: null, parameter: "query.page", reason: "" };
// @ts-expect-error The parameter is null, not absent, when nothing single decided.
const incomplete: EmulatorRefusal = { operation: null, reason: "" };
void [refusedOperation, refusedBody, incomplete, refusal?.closest?.[0], confirmed.parameter, confirmed.closest];
