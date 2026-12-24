import { describe, expect, it, vi } from "vitest";

import type { ChangeStorage } from "../changes.js";

import { barrier, collect, message, setup, token } from "./changes-fixtures.js";

describe("the workspace change stream", () => {
    it("starts following on first pull and catches up even while new webhook traffic is queued", async () => {
        const { mock, ws, storage } = await setup();
        const producer = ws.changes({ storage });
        const first = (await producer.next()).value!;
        expect(first).toMatchObject({ source: "initial", cursor: { sequence: 1 } });
        const count = (await producer.snapshot()).records.length;
        const requests = mock.requests.length;
        const reader = ws.changes({ storage, intervalMs: false });
        expect((await reader.next()).value).toEqual(first);
        expect(mock.requests).toHaveLength(requests);

        const tag = mock.state.tags[0]!;
        tag.name = "Queued";
        await producer.webhooks({ expectedToken: token }).receive(message("TAG_UPDATED", tag));
        mock.state.tags.shift();
        for (let i = 1; i < count; i++) await reader.next();
        expect((await reader.next()).value).toMatchObject({ source: "webhook", type: "updated", id: tag.id });
        expect((await reader.next()).value).toMatchObject({ source: "reconcile", type: "removed", id: tag.id });
        await Promise.all([producer.close(), reader.close()]);
    });

    it("opens lazily, covers all collections, and orders one snapshot independently of paging or list order", async () => {
        const { mock, ws } = await setup({
            scenarios: ["archived", "required-custom-fields"],
            seed: { tags: Array.from({ length: 110 }, (_, i) => ({ name: `tag ${i}` })) },
        });
        const first = ws.changes({ mode: "once", pageSize: 9 });
        expect(mock.requests).toHaveLength(0);
        const events = await collect(first);
        const tables = {
            workspace: [mock.workspace], users: mock.state.users, projects: mock.state.projects, tasks: mock.tasks,
            tags: mock.state.tags, clients: mock.state.clients, timeEntries: mock.state.entries, customFields: mock.state.customFields,
        };
        for (const [kind, fixtures] of Object.entries(tables)) {
            const actual = events.filter((change) => change.kind === kind);
            expect(actual.map(({ id }) => id)).toEqual(fixtures.map((row) => row.id).sort());
        }
        expect(events.every((event) => event.type === "created" && event.source === "initial" &&
            event.before === null && event.after.id === event.id && event.revision === 1)).toBe(true);
        expect(events.map((event) => event.cursor.sequence)).toEqual(events.map((_, i) => i + 1));
        expect(events.find((event) => event.kind === "users")!.after).not.toHaveProperty("activeWorkspace");
        expect(mock.requests.every((req) => req.method === "GET")).toBe(true);
        expect(await first.next()).toEqual({ done: true });
        mock.state.tags.reverse();
        const second = await collect(ws.changes({ mode: "once" }));
        expect(second.map((event) => event.id)).toEqual(events.map((event) => event.id));
        expect(second[0]!.cursor.stream).not.toBe(events[0]!.cursor.stream);
    });

    it("delivers every real transition in pull order, including a return to a previous value", async () => {
        const { ws, mock } = await setup();
        const feed = ws.changes({ intervalMs: false });
        const initial = await feed.reconcile();
        for (let i = 0; i < initial.total; i++) await feed.next();
        const tag = mock.state.tags[0]!;
        const original = tag.name;
        const next = feed.next();
        const following = feed.next();
        tag.name = "Renamed";
        expect((await feed.reconcile()).changes).toBe(1);
        expect((await feed.reconcile()).changes).toBe(0);
        tag.name = original;
        await feed.reconcile();
        expect((await next).value).toMatchObject({
            type: "updated", kind: "tags", source: "reconcile", before: { name: original }, after: { name: "Renamed" },
            cursor: { sequence: initial.total + 1 },
        });
        expect((await following).value).toMatchObject({
            type: "updated", kind: "tags", before: { name: "Renamed" }, after: { name: original },
            cursor: { sequence: initial.total + 2 },
        });
        const waiting = feed.next();
        await feed.return();
        expect((await waiting).done).toBe(true);
        await feed.close();
    });

    it("rejects unverified, oversized and cross-workspace hints, and ignores untrusted fields and URLs", async () => {
        const { ws, mock } = await setup();
        const feed = ws.changes();
        const onError = vi.fn();
        const receiver = feed.webhooks({ expectedToken: token, onError, maxBodyBytes: 200 });
        expect(receiver).not.toHaveProperty("dispatch");
        expect(await receiver.receive(message("NEW_TAG", {}, "wrong"))).toMatchObject({ status: 401 });
        expect(await receiver.receive(message("NEW_TAG", { name: "X".repeat(201) }))).toMatchObject({ status: 413 });
        expect(await receiver.receive(message("NEW_TAG", { workspaceId: "other" }))).toMatchObject({ status: 500 });
        expect(await receiver.receive(message("NEW_TAG", null))).toMatchObject({ status: 500 });
        expect(onError.mock.calls.every((args) => args.length === 1)).toBe(true);
        expect(await receiver.receive(message("__proto__", {}))).toMatchObject({ status: 200 });
        expect(mock.requests).toHaveLength(0);

        const tag = mock.state.tags[0]!;
        const request = message("TAG_DELETED", { id: tag.id, name: "untrusted" });
        const reply = await receiver.fetch(new Request("https://receiver.example/", {
            method: "POST", headers: request.headers, body: request.payload,
        }));
        expect(reply.status).toBe(200);
        const baseline = await feed.snapshot();
        expect(baseline.records.find((row) => row.id === tag.id)?.data.name).toBe(tag.name);
        const hints = { userId: "../../outside", id: "https://other.example/" };
        await receiver.receive(message("TIME_ENTRY_DELETED", hints));
        expect(mock.requests.every(({ path }) => path.startsWith("/workspaces/" + mock.workspaceId) &&
            !path.includes("outside") && !path.includes("other.example"))).toBe(true);
        expect((await feed.snapshot()).revision).toBe(1);
        for await (const change of feed) {
            expect(change.source).toBe("initial");
            break;
        }
        expect(await receiver.receive(request)).toMatchObject({ status: 500 });
    });

    it("recovers a tag created after its page in the initial reconciliation despite duplicate deliveries", async () => {
        const started = barrier();
        const release = barrier();
        const { ws, storage } = await setup({}, async (input, init) => {
            const request = new Request(input, init);
            const response = await fetch(request);
            if (request.method === "GET" && request.url.includes("/tags?")) {
                started.release();
                await release.open;
            }
            return response;
        });
        const feed = ws.changes({ storage });
        const receiver = feed.webhooks({ expectedToken: token });
        const initial = feed.reconcile();
        await started.open;
        const tag = await ws.tags.create({ name: "Created mid-scan" });
        const hint = message("NEW_TAG", { id: tag.id, name: "Stale value" });
        const deliveries = Promise.all([receiver.receive(hint), receiver.receive(hint)]);
        release.release();
        const { cursor } = await initial;
        expect((await deliveries).map((r) => r.status)).toEqual([200, 200]);
        await feed.close();
        expect(await collect(ws.changes({ storage, mode: "replay", after: cursor }))).toMatchObject([{
            type: "created", kind: "tags", id: tag.id, source: "webhook", after: { name: tag.name },
            cursor: { stream: cursor.stream, sequence: cursor.sequence + 1 },
        }]);
    });

    it("observes a second delivery racing the first page, without publishing duplicate or stale payloads", async () => {
        const started = barrier();
        const release = barrier();
        let pause = false;
        const { mock, ws, storage } = await setup({}, async (input, init) => {
            const response = await fetch(input, init);
            if (pause && new Request(input, init).url.includes("/tags?")) {
                pause = false;
                started.release();
                await release.open;
            }
            return response;
        });
        const feed = ws.changes({ storage });
        const { cursor } = await feed.reconcile();
        const receiver = feed.webhooks({ expectedToken: token });
        const tag = mock.state.tags[0]!;
        const rename = message("TAG_UPDATED", tag);
        const offset = mock.requests.length;
        tag.name = "First";
        pause = true;
        const first = receiver.receive(rename);
        await started.open;
        tag.name = "Second";
        const more = Promise.all([receiver.receive(rename), receiver.receive(message("TAG_DELETED", tag))]);
        release.release();
        expect((await first).status).toBe(200);
        expect((await more).map((r) => r.status)).toEqual([200, 200]);
        expect(mock.requests.slice(offset).every((r) => r.path.includes("/tags?"))).toBe(true);
        const events = await collect(ws.changes({ storage, after: cursor, mode: "replay" }));
        expect(events).toMatchObject([
            { type: "updated", source: "webhook", after: { name: "First" } },
            { type: "updated", source: "webhook", before: { name: "First" }, after: { name: "Second" } },
        ]);
        await feed.close();
    });

    it("reads only the users that a burst of deliveries names, each one time", async () => {
        const { mock, ws, storage } = await setup();
        mock.state.entries.push({ ...mock.state.entries.find((entry) => entry.userId === mock.userId)!, id: "e40000000000000000000001" });
        const feed = ws.changes({ storage });
        const receiver = feed.webhooks({ expectedToken: token });
        await feed.reconcile();
        const start = mock.requests.length;
        const other = mock.state.entries.find((entry) => entry.userId !== mock.userId)!;
        const burst = [...mock.state.entries.filter((entry) => entry.userId === mock.userId), other];
        expect(burst.length).toBeGreaterThan(2);
        const replies = await Promise.all([...burst, ...burst].map((entry) => receiver.receive(message("TIME_ENTRY_UPDATED", entry))));
        expect(new Set(replies.map((reply) => reply.status))).toEqual(new Set([200]));
        expect(mock.requests.slice(start).map((request) => request.path.replace(/\?.*/, "")).sort())
            .toEqual([mock.userId, other.userId].map((id) => `/workspaces/${mock.workspaceId}/user/${id}/time-entries`).sort());
        await feed.close();
    });

    it("reads the time of everybody once when deletions of several people wait, and again for one that comes later", async () => {
        const { mock, ws, storage } = await setup();
        const feed = ws.changes({ storage });
        const receiver = feed.webhooks({ expectedToken: token });
        await feed.reconcile();
        const own = mock.state.entries.find((entry) => entry.userId === mock.userId)!;
        const other = mock.state.entries.find((entry) => entry.userId !== mock.userId)!;
        const gone = [own, other];
        mock.state.entries = mock.state.entries.filter((entry) => !gone.includes(entry));
        const start = mock.requests.length;
        const replies = await Promise.all(gone.map((entry) => receiver.receive(message("TIME_ENTRY_DELETED", entry))));
        expect(replies.map(({ status }) => status)).toEqual([200, 200]);
        const { records } = await feed.snapshot();
        expect(records.filter(({ id }) => gone.some((entry) => entry.id === id))).toEqual([]);
        // One user, then the roster and each user.
        expect(mock.requests.slice(start)).toHaveLength(2 + mock.state.users.length);

        const before = mock.requests.length;
        expect(await receiver.receive(message("TIME_ENTRY_DELETED", own))).toMatchObject({ status: 200 });
        expect(mock.requests.length).toBeGreaterThan(before);
        await feed.close();
    });

    it("never sleeps past a verified commit racing an empty log read", async () => {
        const { ws, mock, storage } = await setup();
        const writer = ws.changes({ storage });
        const { cursor } = await writer.reconcile();
        await writer.close();
        const started = barrier();
        const release = barrier();
        const delayed: ChangeStorage = {
            ...storage,
            async read(...args) {
                const page = await storage.read(...args);
                started.release();
                await release.open;
                return page;
            },
        };
        const feed = ws.changes({ storage: delayed, after: cursor, intervalMs: false });
        await feed.reconcile();
        const pending = feed.next();
        await started.open;
        const tag = mock.state.tags[0]!;
        tag.name = "Woken";
        await feed.webhooks({ expectedToken: token }).receive(message("TAG_UPDATED", tag));
        release.release();
        expect((await pending).value).toMatchObject({ kind: "tags", after: { name: "Woken" } });
        await feed.close();
    });

    it("repairs a missed deletion while idle, and return cancels the next wait", async () => {
        const { ws, mock } = await setup();
        const feed = ws.changes({ intervalMs: 30 });
        const initial = await feed.reconcile();
        for (let i = 0; i < initial.total; i++) await feed.next();
        const removed = mock.state.tags.pop()!;
        expect((await feed.next()).value).toMatchObject({
            source: "reconcile", type: "removed", id: removed.id, before: { name: removed.name }, after: null,
        });
        const pending = feed.next();
        await new Promise<void>((resolve) => setImmediate(resolve));
        await feed.return();
        expect((await pending).done).toBe(true);
        const count = mock.requests.length;
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(mock.requests).toHaveLength(count);
    });

    it("propagates caller cancellation through an in-flight HTTP request and does not advance the mirror", async () => {
        const started = barrier();
        const { ws, storage } = await setup({}, (input, init) => {
            const { signal } = new Request(input, init);
            return new Promise<Response>((_resolve, reject) => {
                signal.addEventListener("abort", () => { reject(new Error("interrupted")); }, { once: true });
                started.release();
            });
        });
        const ctrl = new AbortController();
        const feed = ws.changes({ storage, signal: ctrl.signal });
        const pending = feed.next();
        await started.open;
        const reason = new Error("shutting down");
        ctrl.abort(reason);
        await expect(pending).rejects.toBe(reason);
        await feed.close();
        await expect(storage.load(ws.workspaceId)).resolves.toEqual({ revision: 0, records: [], cursor: null });
        await expect(ws.changes({ signal: ctrl.signal }).next()).rejects.toBe(reason);
    });

    it("waits for an in-flight commit on shutdown and leaves its results replayable", async () => {
        const { ws, storage } = await setup();
        const started = barrier();
        const release = barrier();
        const feed = ws.changes({
            storage: {
                ...storage,
                async commit(...args) {
                    started.release();
                    await release.open;
                    return storage.commit(...args);
                },
            },
        });
        const pending = feed.next();
        await started.open;
        const stopped = vi.fn();
        const closing = feed.close().then(stopped);
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(stopped).not.toHaveBeenCalled();
        release.release();
        await closing;
        expect((await pending).done).toBe(true);
        const events = await collect(ws.changes({ storage, mode: "replay" }));
        expect(events[0]).toMatchObject({ source: "initial", cursor: { sequence: 1 } });
    });

    it("keeps the previous head intact on a denied, malformed or truncated scan", async () => {
        let fault: "bad-list" | "denied" | undefined;
        const { ws, storage, mock } = await setup({}, async (input, init) => {
            if (fault && new Request(input, init).url.includes("/time-entries?")) {
                return fault === "denied" ? Response.json({}, { status: 403 }) : Response.json("");
            }
            return fetch(input, init);
        });
        const feed = ws.changes({ storage });
        const { cursor } = await feed.reconcile();
        const before = await feed.snapshot();
        mock.state.tags.pop();
        fault = "denied";
        await expect(feed.reconcile()).rejects.toMatchObject({ statusCode: 403 });
        fault = "bad-list";
        await expect(feed.reconcile()).rejects.toThrow();
        fault = undefined;
        await expect(ws.changes({ storage, mode: "once", pageSize: 1, maxPages: 1 }).next()).rejects.toThrow(/maxPages/);
        expect(await feed.snapshot()).toEqual(before);
        expect(await collect(ws.changes({ storage, after: cursor, mode: "replay" }))).toEqual([]);
        expect((await feed.reconcile()).changes).toBe(1);
        await feed.close();
    });

    it("validates limits and resume requirements before making a request", async () => {
        const { mock, ws } = await setup();
        for (const intervalMs of [0, 0.5, 2 ** 31, NaN]) expect(() => ws.changes({ intervalMs })).toThrow(RangeError);
        expect(() => ws.changes({ mode: "replay" })).toThrow(/storage/);
        expect(() => ws.changes({ after: { stream: "new", sequence: 1 } })).toThrow(/storage/);
        expect(() => ws.changes({ pageSize: 201 })).toThrow(RangeError);
        expect(() => ws.changes({ maxPages: -1 })).toThrow(RangeError);
        expect(() => ws.changes(JSON.parse('{"mode":"unknown"}') as object)).toThrow(/mode/);
        expect(mock.requests).toHaveLength(0);
    });
});
