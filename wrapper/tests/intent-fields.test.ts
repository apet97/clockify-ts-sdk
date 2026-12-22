import { describe, expect, it } from "vitest";

import { createClockifyEmulator } from "../../testkit/emulator.mjs";
import { createClockifyClient } from "../create-client.js";
import { type IntentLookup, resolveIntentRef, type WorkLogInput, type WorkStartInput, type WorkStopInput } from "../intents.js";

function setup() {
    const local = createClockifyEmulator({ rateLimit: false });
    const sent: string[] = [];
    const client = createClockifyClient({
        apiKey: "offline",
        fetch: async (input, init) => {
            const request = new Request(input, init);
            sent.push(request.method);
            return local.fetch(request);
        },
    });
    const ws = client.workspace(local.workspaceId).withContext({ userId: local.userId, timeZone: "UTC" });
    return { client, local, sent, ws };
}

const day = { duration: "7.5h", date: "2026-02-02", time: "09:00" };
type Row = [key: string, value: unknown, hint: string];
const references: Row[] = [
    ["projectId", "p", "Use project: { id }."], ["taskId", "t", "Use task: { id }."], ["tagIds", ["g"], "Use tags: [{ id }]."],
];

describe("a field that an intent does not know", () => {
    it.each<Row>([
        ...references,
        ["startTime", "10:00", "Use date with time, or start."], ["end", "2026-02-02T17:00:00Z", "Use duration."], ["endTime", "17:00", "Use duration."],
        ["timezone", "Europe/Belgrade", "Use timeZone."],
        ["userId", "u", "Use timeEntries.createForUser for another user: a log is always for the caller."],
        ["note", "x", "The fields are project, task, tags, description, billable, duration, date, time, timeZone, start."],
        ["projectId", undefined, "Use project: { id }."],
    ])("ends ws.work.log with %s before any request", async (key, value, hint) => {
        const { sent, ws } = setup();
        await expect(ws.work.log({ ...day, [key]: value } as WorkLogInput)).rejects.toThrow(new TypeError(`Unknown field "${key}". ${hint}`));
        expect(sent).toEqual([]);
    });

    it.each<Row>([
        ...references,
        ["startTime", "10:00", "Use start, with a UTC offset or Z."], ["date", "2026-02-02", "Use start, with a UTC offset or Z."],
        ["duration", "1h", "The fields are project, task, tags, description, billable, start, userId."],
    ])("ends ws.work.start with %s before any request", async (key, value, hint) => {
        const { sent, ws } = setup();
        await expect(ws.work.start({ description: "Handover", [key]: value } as WorkStartInput)).rejects.toThrow(new TypeError(`Unknown field "${key}". ${hint}`));
        expect(sent).toEqual([]);
    });

    it.each([
        ["endTime", "17:00", "Use end, with a UTC offset or Z."], ["description", "Handover", "The fields are end, userId."],
    ])("ends ws.work.stop with %s before any request", async (key, value, hint) => {
        const { sent, ws } = setup();
        await expect(ws.work.stop({ [key]: value } as WorkStopInput)).rejects.toThrow(new TypeError(`Unknown field "${key}". ${hint}`));
        expect(sent).toEqual([]);
    });

    it.each([
        [{ task: { name: "Review", projectId: "p" } }, "projectId", "Use project beside the task."],
        [{ project: { name: "Website", clientId: "c" } }, "clientId", "Use resolveIntentRef to find a project of one client, then project: { id }."],
        [{ tags: [{ id: "g", archived: false }] }, "archived", "The fields are id, name."],
    ])("ends ws.work.log with one inside the reference %j before the write", async (reference, key, hint) => {
        const { sent, ws } = setup();
        await expect(ws.work.log({ ...day, ...reference } as WorkLogInput)).rejects.toThrow(new TypeError(`Unknown field "${key}". ${hint}`));
        expect(sent.filter((method) => method !== "GET")).toEqual([]);
    });

    it.each<[object, string, string]>([
        [{ kind: "task", name: "Review", project: "p" }, "project", "Use projectId."],
        [{ kind: "project", name: "Website", client: "c" }, "client", "Use clientId."],
        [{ kind: "tag", id: "g" }, "id", "Use value."],
        [{ kind: "tag", name: "Internal", archived: true }, "archived", "The fields are kind, name, value, projectId, clientId, includeArchived."],
    ])("ends resolveIntentRef with %j before any request", async (lookup, key, hint) => {
        const { client, local, sent } = setup();
        await expect(resolveIntentRef(client, local.workspaceId, lookup as IntentLookup)).rejects.toThrow(new TypeError(`Unknown field "${key}". ${hint}`));
        expect(sent).toEqual([]);
    });

    it("does not stop a log with every field that ws.work.log knows", async () => {
        const { local, ws } = setup();
        const [project, tag] = [local.state.projects[2]!, local.state.tags[0]!];
        const task = await ws.tasks.create({ projectId: String(project.id), name: "Field check" });
        const receipt = await ws.work.log({
            ...day, timeZone: "Europe/Belgrade", project: { id: String(project.id) }, task: { id: task.id! }, tags: [{ id: String(tag.id) }],
            description: "Handover", billable: false,
        });
        expect(receipt.returned).toMatchObject({ projectId: project.id, taskId: task.id, tagIds: [tag.id], timeInterval: { start: "2026-02-02T08:00:00Z" } });
    });
});

it("says how to give the time zone of a local date", async () => {
    const { client, local, sent } = setup();
    await expect(client.workspace(local.workspaceId).work.log(day)).rejects.toThrow("Pass timeZone, or bind the caller with loadWorkspaceCaller.");
    expect(sent).toEqual([]);
});
