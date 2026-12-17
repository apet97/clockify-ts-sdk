const TOTALS_SETTLE_MS = 15_000;
const ENTRY_SETTLE_MS = 1_700;
const ROUNDS = 2;
const RESTORE_SETTLE_MS = 1_000;

/**
 * Measures the two independent totals immediately after writing one minute.
 * Every check uses the synthetic project and task created for this run.
 */
export async function measureTotals({ send, pause, ids, roster, last, check, checkEntry }, projectId, taskId, name) {
    const owners = [...roster.keys()].filter(key => roster.get(key) === "owner");
    if (owners.length !== 1 || ids.has(owners[0])) throw new Error("unexpected_totals_owner");
    const [userId] = owners;
    ids.add(userId);
    const project = { projectId }, task = { projectId, taskId };
    const saved = [];
    let sequence = 0;
    let shortWindow = false;
    async function totals(phase, taskFirst) {
        const minutes = saved.filter(item => item.body.taskId === taskId).length;
        const expected = n => n ? "PT" + n + "M" : "PT0S";
        const order = taskFirst ? ["tasks", "projects"] : ["projects", "tasks"];
        const pending = new Set(order);
        for (const ms of [0, 100, 300, 750, 1500, 3000, 5000, 7500, 10000, 15000, 30000, 30000]) {
            if (ms) await pause(ms);
            for (const resource of pending) {
                const detail = resource === "tasks";
                const found = await send("totals-" + phase, resource + ".get", detail ? task : project);
                check(resource, found, detail ? { projectId, name, status: "ACTIVE" } :
                    { name, archived: false, public: true }, detail ? taskId : projectId);
                if (last().status !== 200) throw new Error("unexpected_totals_read");
                if (found.duration === expected(detail ? minutes : saved.length)) pending.delete(resource);
                else if (phase === "created" && sequence === 1 && found.duration !== "PT0S") {
                    throw new Error("unexpected_initial_total");
                }
            }
            if (!pending.size) {
                const items = await send("totals-task-list", "tasks.list", { projectId, "page-size": 10 });
                if (!Array.isArray(items) || items.length !== 1 || last().lastPage === false ||
                    last().status !== 200) throw new Error("unexpected_totals_task_list");
                check("tasks", items[0], { projectId, name, status: "ACTIVE" }, taskId);
                await pause(TOTALS_SETTLE_MS);
                return;
            }
        }
        if (phase !== "created" || sequence !== 1 || saved.length !== 1 || minutes !== 1) {
            throw new Error("totals_not_settled");
        }
        const items = await send("totals-window-tasks", "tasks.list", { projectId, "page-size": 10 });
        if (!Array.isArray(items) || items.length !== 1 || last().lastPage === false ||
            last().status !== 200) throw new Error("unexpected_totals_task_list");
        check("tasks", items[0], { projectId, name, status: "ACTIVE" }, taskId);
        const listed = await send("totals-window-entry", "timeEntries.listForUser", { userId, project: projectId, "page-size": 10 });
        if (!Array.isArray(listed) || listed.length !== 1 || last().lastPage === false || last().status !== 200) {
            throw new Error("unexpected_totals_window");
        }
        verify(listed[0], saved[0]);
        shortWindow = true;
    }
    function verify(entry, { body, key }) {
        check("timeEntries", entry, { userId, description: body.description, projectId,
            taskId: body.taskId ?? null, isLocked: false, type: "REGULAR" }, key);
        checkEntry(entry, body, userId);
        if (entry.tagIds?.length || entry.approvalRequestId || entry.timeInterval.duration !== "PT1M") {
            throw new Error("unexpected_totals_entry");
        }
    }
    async function add(linked) {
        const index = sequence++;
        const instant = minutes => new Date(Date.UTC(2026, 11, 1, 15, index * 2 + minutes)).toISOString().replace(".000Z", "Z");
        const body = { description: name + "-" + index, start: instant(0), end: instant(1), ...(linked ? task : project) };
        const result = await send("totals-add", "timeEntries.create", body);
        const key = result?.id;
        if (last().status !== 201 || ids.has(key) || roster.has(key)) throw new Error("reused_totals_entry");
        verify(result, { body, key });
        ids.add(key);
        saved.push({ body, key });
        await totals("created", index % 2 === 0);
    }
    async function remove() {
        const item = saved.at(-1);
        const ref = { timeEntryId: item.key };
        await pause(ENTRY_SETTLE_MS);
        const read = await send("totals-verify", "timeEntries.get", ref);
        if (last().status !== 200) throw new Error("unexpected_totals_verification");
        verify(read, item);
        await send("totals-remove", "timeEntries.delete", ref);
        if (last().status !== 204) throw new Error("unconfirmed_totals_removal");
        saved.pop();
        await totals("removed", (sequence + saved.length) % 2 === 1);
    }
    async function empty() {
        const entries = await send("totals-inventory", "timeEntries.listForUser", { userId, project: projectId, "page-size": 10 });
        if (!Array.isArray(entries) || entries.length || last().lastPage === false || last().status !== 200) {
            throw new Error("unexpected_totals_inventory");
        }
    }
    await totals("initial", true);
    await empty();
    for (let round = 0; round < ROUNDS; round++) {
        try {
            await add(true);
            if (!shortWindow) {
                await add(true);
                await add(false);
            }
        } finally {
            while (saved.length) await remove();
        }
        await pause(RESTORE_SETTLE_MS);
        await totals("restored", false);
        await empty();
        if (shortWindow) break;
    }
}
