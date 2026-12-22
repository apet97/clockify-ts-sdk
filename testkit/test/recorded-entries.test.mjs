// The twin against sessions with time entries that scripts/live/whole-reply-probe.mjs recorded with one API key for each role.
import assert from "node:assert/strict";
import { test } from "node:test";

import { recordedSession } from "./recorded-session.mjs";

// Clockify names the user or the workspace in this message at random (write-errors-repeat-owner.json rows 519 to 528).
const either = (message) => message?.replace(/^(Time entry (?:with ID \S+ )?doesn't belong to) (User|Workspace)$/, "$1 either");
const same = (row, { status, body }) => status === row.status &&
    (status < 400 || (body?.code === row.response?.code && either(body?.message) === either(row.response?.message)));

/** Sends a session again and lists the judged rows that `right` does not accept, by default those with another status or refusal. */
async function differences(name, judged = () => true, right = same) {
    const { rows, twin, send } = recordedSession(name), differ = [];
    try {
        for (const [index, row] of rows.entries()) {
            const reply = await send(row);
            if (judged(row) && !right(row, reply)) {
                differ.push([index, row.role, row.case, row.status, "twin", reply.status, JSON.stringify(reply.body)?.slice(0, 120)].join(" "));
            }
        }
    } finally {
        await twin.close();
    }
    return differ;
}

test("a request about several entries, or about a deleted one, is refused as Clockify refuses it, for each role", async () => {
    // The two cases that are left out: who manages whom, and the refusal of the web server, for which 500 IDs make the address too long.
    assert.deepEqual(await differences("live-timers", (row) => !/^managers\.|^delete-many\.500-ids$/.test(row.case)), []);
    assert.deepEqual(await differences("live-entry-replacements"), []);
});

test("an ID that is no 24 hexadecimal digits is refused by its length or its first wrong letter, and a capital letter is none", async () => {
    const malformed = /\.(?:letters-y|words|capital-letter|23-digits|25-digits|letter-at-the-end|a-number)$/;
    assert.deepEqual(await differences("live-small-refusals", (row) => malformed.test(row.case)), []);
});

test("a lock date refuses every write below administrator that touches an entry before it, and nothing after it", async () => {
    // A bulk update answers in either order (live-timers.json rows 128 and 135).
    const locks = (body) => JSON.stringify([body].flat().filter((item) => item?.timeInterval).map(({ id, isLocked }) => [id, isLocked]).sort());
    const reads = (row) => row.method === "GET" || row.case === "batch";
    const right = (row, reply) => same(row, reply) && (row.status >= 300 || reads(row) || locks(reply.body) === locks(row.response));
    // The expenses and the reports have their own tests.
    assert.deepEqual(await differences("live-settings-lock", (row) => !/^(managers|expense|category|report|request)/.test(row.case), right), []);
});

test("a lock date locks each expense before it, and refuses every write below administrator that touches one", async () => {
    const shown = (body) => JSON.stringify([body?.expenses?.expenses ?? body].flat().filter((item) => item?.date).map(({ date, locked }) => [date, locked]));
    const right = (row, reply) => same(row, reply) && (row.status >= 300 || shown(reply.body) === shown(row.response));
    assert.deepEqual(await differences("live-settings-lock", (row) => row.case.startsWith("expense."), right), []);
});

test("a person's entries start at page 1 for page 0, page -1 and no page, and an unknown person is refused for each role", async () => {
    const names = (rows) => rows.map((entry) => entry.description.split("-").at(-1));
    const right = (row, reply) => same(row, reply) && (row.status !== 200 || assert.deepEqual(names(reply.body), names(row.response), row.case) === undefined);
    assert.deepEqual(await differences("live-project-details", (row) => /^entr(?:y|ies|ies-of-nobody)\./.test(row.case), right), []);
});

test("administrators change and delete an entry that Clockify made for a day off or a holiday, and a member edits its own only in bulk", async () => {
    const { rows, twin, send } = recordedSession("live-time-off-entries");
    try {
        for (const row of rows.slice(0, 3)) await send(row);
        const local = Object.fromEntries([["projectId", twin.state.projects, 0], ["taskId", twin.state.tasks, 2]]
            .map(([key, table, row]) => [key, table.find(({ name }) => name === rows[row].response.name).id]));
        // Each entry as the plain list shows it to the owner, and the first and the last request about it.
        const { hourlyRate, costRate } = rows[88].response[0];
        for (const [made, first, last] of [[7, 23, 40], [46, 46, 70], [75, 78, 83], [88, 89, 92]]) {
            twin.state.entries.push({ ...structuredClone(rows[made].response[0]), ...local, hourlyRate, costRate });
            for (let index = first; index <= last; index++) {
                // The hydrated list shows more of its person than the twin keeps. The reports have their own tests.
                if (/hydrated|report/.test(rows[index].case)) continue;
                const { status, body } = await send(rows[index]);
                assert.deepEqual([status, body], [rows[index].status, rows[index].response], `row ${index} ${rows[index].role} ${rows[index].case}`);
            }
        }
        // No recording has these requests for such an entry.
        const entry = { ...structuredClone(rows[46].response[0]), ...local }, base = `/workspaces/${twin.workspaceId}`, member = twin.asUser(entry.userId, { settings: twin.settings });
        twin.state.entries.push(entry);
        for (const [method, path, body] of [["POST", `/user/${entry.userId}/time-entries/${entry.id}/duplicate`], ["DELETE", `/user/${entry.userId}/time-entries?time-entry-ids=${entry.id}`],
            ["POST", "/time-entries/batch", { timeEntryIds: [entry.id] }]]) {
            const reply = await member.fetch(base + path, { method, ...(body && { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }) });
            assert.deepEqual([reply.status, (await reply.json()).parameter], [501, "seed.entries"], method + " " + path);
        }
    } finally {
        await twin.close();
    }
});
