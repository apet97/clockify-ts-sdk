// Measure visibility of completed entry minutes independently of entry GETs.
// One project, one task, two rounds. The third minute of each round belongs
// to the project alone and must leave the task at two minutes.
import { isDeepStrictEqual } from "node:util";

const id = value => typeof value === "string" && /^[a-f0-9]{24}$/.test(value);
const fail = index => { throw new TypeError("Invalid total visibility recording at row " + index); };
const duration = minutes => minutes ? "PT" + minutes + "M" : "PT0S";

export function parseTotalVisibility(recording) {
    return parseTotalExperiment(recording).samples;
}

export function parseTotalExperiment(recording) {
    if (recording?.schemaVersion !== 1 || recording.feature !== "testkit-totals" || !Array.isArray(recording.rows)) fail(0);
    const { rows } = recording;
    const first = rows[0];
    const workspace = first?.response?.id;
    const profile = recording.settings?.[first?.settings];
    if (!id(workspace) || !profile || !Object.keys(profile).length) fail(0);
    const root = "/workspaces/" + workspace;
    let cursor = 0, last = 0;
    function take(label, method, path, status = 200, query = {}) {
        const index = cursor++;
        const item = rows[index];
        const { sentMs, receivedMs } = item?.observed ?? {};
        if (item?.case !== label || item.method !== method || item.status !== status || item.role !== "owner" ||
            item.tokenType !== "apiKey" || item.plan !== "TRIAL" || item.region !== "global" ||
            item.settings !== first.settings || item.request?.path !== root + path ||
            !isDeepStrictEqual(item.request.query, query) ||
            (["GET", "DELETE"].includes(method) && item.request.body !== undefined) ||
            !Number.isSafeInteger(sentMs) || sentMs < last || !Number.isSafeInteger(receivedMs) || receivedMs < sentMs) fail(index);
        last = receivedMs;
        return item;
    }
    function settings(label) {
        const { response } = take(label, "GET", "");
        if (response?.id !== workspace || response.featureSubscriptionType !== "TRIAL" ||
            !isDeepStrictEqual(response.workspaceSettings, profile)) fail(cursor - 1);
    }
    function hooks() {
        if (take("visibility-listeners", "GET", "/webhooks").response !== null) fail(cursor - 1);
    }
    settings("workspace");
    hooks();
    const roster = take("visibility-roster", "GET", "/users", 200, { "include-roles": "true", "page-size": "200" });
    if (roster.response !== null || roster.lastPage !== true) fail(cursor - 1);
    const name = rows[cursor]?.request?.query?.name;
    if (typeof name !== "string" || !/^zz-sdk-test-\d{17}-totals$/.test(name)) fail(cursor);
    function inventory() {
        for (const archived of ["false", "true"]) {
            const list = take("visibility-inventory", "GET", "/projects", 200, { archived, name, "page-size": "200" });
            if (list.response !== null || list.lastPage === false) fail(cursor - 1);
        }
    }
    inventory();
    const issued = new Set([workspace]);
    function unique(key) {
        if (!id(key) || issued.has(key)) fail(cursor - 1);
        issued.add(key);
        return key;
    }
    function create(path, body, verify) {
        const row = take("visibility-create", "POST", path, 201);
        const key = unique(row.response?.id);
        if (!isDeepStrictEqual(row.request.body, body) || !verify(row.response, key)) fail(cursor - 1);
        const target = path + "/" + key;
        while (rows[cursor]?.case === "visibility-read" && [400, 404].includes(rows[cursor]?.status)) {
            const miss = take("visibility-read", "GET", target, rows[cursor].status);
            if (miss.status === 400 && miss.code !== 501) fail(cursor - 1);
        }
        if (!verify(take("visibility-read", "GET", target).response, key)) fail(cursor - 1);
        return key;
    }
    const project = (row, key) => row?.id === key && row.name === name && row.workspaceId === workspace &&
        row.public === true && row.archived === false;
    const projectId = create("/projects", { name, isPublic: true }, project);
    const projectPath = "/projects/" + projectId;
    const task = (row, key) => row?.id === key && row.name === name && row.projectId === projectId && row.status === "ACTIVE";
    const taskId = create(projectPath + "/tasks", { name }, task);
    const taskPath = projectPath + "/tasks/" + taskId;
    const saved = [], samples = [], unfinished = [];
    function checkTotals(label, writeRow, linked) {
        const pending = new Set(["projects", "tasks"]);
        const missed = { projects: [], tasks: [] };
        while (pending.size) {
            const index = cursor;
            if (rows[index]?.case === "totals-window-tasks") {
                // Only the first write has a known zero baseline for this
                // early stop. The 12 remaining reads span over 100 seconds.
                if (label !== "totals-created" || saved.length !== 1 || writeRow !== firstWrite) fail(index);
                for (const resource of pending) {
                    const misses = missed[resource];
                    if (misses.length !== 12 || misses.some(i => rows[i].response.duration !== "PT0S")) fail(index);
                    const lowerBoundMs = rows[misses.at(-1)].observed.sentMs - rows[writeRow].observed.receivedMs;
                    if (lowerBoundMs < 100000) fail(index);
                    unfinished.push({ resource, operation: "create", linked: true, writeRow, misses, lowerBoundMs });
                }
                break;
            }
            const isTask = rows[index]?.request?.path === root + taskPath;
            const resource = isTask ? "tasks" : "projects";
            const result = take(label, "GET", isTask ? taskPath : projectPath);
            if (!pending.has(resource) || !(isTask ? task(result.response, taskId) : project(result.response, projectId))) fail(index);
            const expected = isTask ? saved.filter(item => item.body.taskId).length : saved.length;
            if (result.response.duration !== duration(expected)) {
                if (typeof result.response.duration !== "string") fail(index);
                missed[resource].push(index);
                continue;
            }
            pending.delete(resource);
            // Reading the unchanged task verifies isolation but cannot time propagation.
            // Seeing zero after deletion cannot time propagation if this
            // resource never showed the saved minute in the first place.
            if (writeRow === undefined || (isTask && !linked) || unfinished.some(s => s.resource === resource)) continue;
            const start = rows[writeRow].observed.receivedMs;
            const misses = missed[resource];
            samples.push({ resource, operation: label === "totals-created" ? "create" : "delete",
                linked, writeRow, readRow: index, misses,
                lowerBoundMs: misses.length ? rows[misses.at(-1)].observed.sentMs - start : 0,
                upperBoundMs: result.observed.receivedMs - start });
        }
        const limited = label === "totals-created" && unfinished.length > 0;
        const listed = take(limited ? "totals-window-tasks" : "totals-task-list", "GET",
            projectPath + "/tasks", 200, { "page-size": "10" });
        if (listed.lastPage === false || !Array.isArray(listed.response) || listed.response.length !== 1 ||
            !task(listed.response[0], taskId)) fail(cursor - 1);
        if (limited) {
            const savedList = take("totals-window-entry", "GET", "/user/" + userId + "/time-entries", 200,
                { project: projectId, "page-size": "10" });
            if (savedList.lastPage === false || !Array.isArray(savedList.response) || savedList.response.length !== 1) fail(cursor - 1);
            verify(savedList.response[0], saved[0]);
        }
    }
    let userId;
    function empty() {
        const owner = rows[cursor]?.request?.path?.split("/")[4];
        if (userId === undefined) userId = unique(owner);
        const list = take("totals-inventory", "GET", "/user/" + userId + "/time-entries", 200,
            { project: projectId, "page-size": "10" });
        if (list.lastPage === false || !isDeepStrictEqual(list.response, [])) fail(cursor - 1);
    }
    function verify(record, { key, body }) {
        if (record?.id !== key || record.userId !== userId || record.workspaceId !== workspace ||
            record.projectId !== projectId || record.taskId !== (body.taskId ?? null) ||
            record.description !== body.description || record.isLocked !== false || record.type !== "REGULAR" ||
            record.timeInterval?.duration !== "PT1M" ||
            Date.parse(record.timeInterval.start) !== Date.parse(body.start) ||
            Date.parse(record.timeInterval.end) !== Date.parse(body.end)) fail(cursor - 1);
    }
    checkTotals("totals-initial");
    empty();
    const firstWrite = cursor;
    for (let round = 0; round < 2; round++) {
        for (let offset = 0; offset < 3; offset++) {
            const index = round * 3 + offset;
            const linked = offset < 2;
            const at = minutes => new Date(Date.UTC(2026, 11, 1, 15, index * 2 + minutes)).toISOString().replace(".000Z", "Z");
            const body = { description: name + "-" + index, start: at(0), end: at(1), projectId, ...(linked && { taskId }) };
            const post = take("totals-add", "POST", "/time-entries", 201);
            if (!isDeepStrictEqual(body, post.request.body)) fail(cursor - 1);
            const entry = { key: unique(post.response?.id), body };
            verify(post.response, entry);
            saved.push(entry);
            checkTotals("totals-created", cursor - 1, linked);
            if (unfinished.length) break;
        }
        while (saved.length) {
            const item = saved.pop();
            const path = "/time-entries/" + item.key;
            verify(take("totals-verify", "GET", path).response, item);
            take("totals-remove", "DELETE", path, 204);
            checkTotals("totals-removed", cursor - 1, Boolean(item.body.taskId));
        }
        checkTotals("totals-restored");
        empty();
        if (unfinished.length) break;
    }
    const archived = take("visibility-archive", "PUT", projectPath);
    if (archived.response?.id !== projectId || archived.response?.archived !== true ||
        !isDeepStrictEqual(archived.request.body, { name, isPublic: true, archived: true })) fail(cursor - 1);
    if (take("visibility-cleanup", "DELETE", projectPath).response?.id !== projectId) fail(cursor - 1);
    inventory();
    hooks();
    settings("visibility-workspace");
    if (cursor !== rows.length) fail(cursor);
    return { samples, unfinished };
}
