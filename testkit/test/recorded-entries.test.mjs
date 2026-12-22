// The twin against sessions with time entries that scripts/live/whole-reply-probe.mjs recorded with one API key for each role.
import assert from "node:assert/strict";
import { test } from "node:test";

import { differences, recordedSession, same } from "./recorded-session.mjs";

test("a request about several entries, or about a deleted one, is refused as Clockify refuses it, for each role", async () => {
    // The two cases that are left out: who manages whom, and the refusal of the web server, for which 500 IDs make the address too long.
    assert.deepEqual(await differences("live-timers", (row) => !/^managers\.|^delete-many\.500-ids$/.test(row.case)), []);
    assert.deepEqual(await differences("live-entry-replacements"), []);
});

test("an ID that is no 24 hexadecimal digits is refused by its length or its first wrong letter, and a capital letter is none", async () => {
    const malformed = /\.(?:letters-y|words|capital-letter|23-digits|25-digits|letter-at-the-end|a-number)$/;
    assert.deepEqual(await differences("live-small-refusals", (row) => malformed.test(row.case)), []);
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

test("an update keeps the custom field values that it does not send, in its reply and in the next read, for the owner and a member", async () => {
    const values = (entry) => entry.customFieldValues?.map(({ customFieldId, value }) => [customFieldId, value]);
    const right = (row, reply) => same(row, reply) && JSON.stringify(values(reply.body)) === JSON.stringify(values(row.response));
    assert.deepEqual(await differences("live-entry-replacements", (row) => /^update\.without-(?:customFields|four)/.test(row.case), right), []);
});

test("the reply to a bulk delete has every field of the entries, in either order", async () => {
    // Clockify gives both orders for the same request: rows 137 and 151 have the same two people and the same times.
    const byStart = (rows) => rows.toSorted((a, b) => a.timeInterval.start < b.timeInterval.start ? -1 : 1);
    const whole = (row, reply) => same(row, reply) && (row.status !== 200 || assert.deepEqual(byStart(reply.body), byStart(row.response), row.role + " " + row.case) === undefined);
    assert.deepEqual(await differences("live-timers", (row) => /^several\..*\.delete$/.test(row.case), whole), []);
});
