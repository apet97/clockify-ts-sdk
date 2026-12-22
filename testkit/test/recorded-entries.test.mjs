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

test("a person's entries start at page 1 for page 0, page -1 and no page, and an unknown person is refused for each role", async () => {
    const names = (rows) => rows.map((entry) => entry.description.split("-").at(-1));
    const right = (row, reply) => same(row, reply) && (row.status !== 200 || assert.deepEqual(names(reply.body), names(row.response), row.case) === undefined);
    assert.deepEqual(await differences("live-project-details", (row) => /^entr(?:y|ies|ies-of-nobody)\./.test(row.case), right), []);
});
