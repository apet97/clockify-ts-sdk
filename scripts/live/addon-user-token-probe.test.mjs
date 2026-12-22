import assert from "node:assert/strict";
import test from "node:test";

import { checkUrl, differences, ordered, shortened } from "./addon-user-token-probe.mjs";
import { DEVELOPER_WORKSPACE } from "./developer-recording.mjs";

const person = "0000000000000000000000a1", stranger = "0000000000000000000000b2";

test("the probe reaches the pinned workspace, the current user and the exchange for its own people only", () => {
    const allowed = new Set([person]), api = "https://developer.clockify.me/api";
    for (const url of [`${api}/v1/user`, `${api}/v1/workspaces`, `${api}/v1/workspaces/${DEVELOPER_WORKSPACE}/tags`, `${api}/addon/user/${person}/token`,
        `${api}/v1/addon/user/${person}/token`]) assert.doesNotThrow(() => checkUrl(url, allowed), url);
    assert.throws(() => checkUrl(`${api}/addon/user/${stranger}/token`, allowed), /exchange_for_another_person/);
    assert.throws(() => checkUrl(`${api}/v1/workspaces`, allowed, "POST"), /route_outside/, "it makes no workspace");
    for (const url of [`${api}/v1/workspaces/${stranger}/tags`, `${api}/v1/user?x=1`,
        `https://api.clockify.me/api/addon/user/${person}/token`, `https://api.clockify.me/api/v1/user`]) {
        assert.throws(() => checkUrl(url, allowed), /route_outside/, url);
    }
});

test("two answers differ by value and not by the order of a list", () => {
    const first = { rows: [{ id: 1, tags: ["a", "b"] }, { id: 2 }], total: 2 };
    assert.deepEqual(differences(ordered(first), ordered({ total: 2, rows: [{ id: 2 }, { tags: ["b", "a"], id: 1 }] })), []);
    assert.deepEqual(differences(first, { rows: [{ id: 1, tags: ["a", "c"] }, { id: 2 }], total: 3 }), ["rows[].tags[]", "total"]);
    assert.deepEqual(differences(first, { rows: [], total: 2 }), ["rows"]);
    assert.deepEqual(differences(null, first), ["(whole body)"]);
});

test("a recorded list keeps its length and two rows", () => {
    assert.deepEqual(shortened({ users: [{ id: 1 }, { id: 2 }, { id: 3 }], names: [] }),
        { users: { listLength: 3, first: [{ id: 1 }, { id: 2 }] }, names: [] });
});
