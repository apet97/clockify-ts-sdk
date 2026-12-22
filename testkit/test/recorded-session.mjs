// Sends the requests of a session that scripts/live/whole-reply-probe.mjs recorded to a twin again.
import { readFileSync } from "node:fs";

import { emulateAddon } from "../addon.mjs";
import { roleBindings } from "../emulator-environment.mjs";
import { createClockifyEmulator } from "../index.mjs";

const id = /[0-9a-f]{24}/g, read = (name) => JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/" + name + ".json", import.meta.url), "utf8"));
/** The own working time of the person with each role, who is the same one in every session: rows 1 to 4, "of-owner" to "of-member". */
const profiles = Object.fromEntries(read("live-member-profiles").rows.slice(1, 5).map((row) => [row.case.slice(3), row.response]));

/** The name and the address of each person that a reply of the session names. */
function peopleOf(rows) {
    const people = new Map(), note = (userId, name, email) => userId && name && people.set(userId, { name, email: email ?? people.get(userId)?.email });
    const walk = (value) => {
        if (value === null || typeof value !== "object") return;
        note(value.userId, value.userName, value.userEmail);
        note(value.updatedBy, value.updatedByUserName);
        Object.values(value).forEach(walk);
    };
    rows.forEach((row) => walk(row.response));
    return people;
}

/**
 * A twin with the people, settings and rates of the session. `send` sends a recorded row as its caller, and the answer has the recorded IDs.
 * With the `scopes` of an add-on, a row that was sent with an installation token is sent with one again.
 */
export function recordedSession(name, { scopes } = {}) {
    const { context, recordedAt, rows } = read(name);
    const workspaceId = rows.find(({ request }) => request.path.startsWith("/workspaces/")).request.path.split("/")[2], { callers, rates, timeZones, plan, workspaceSettings } = context, people = peopleOf(rows);
    const create = scopes ? options => emulateAddon({ ...options, developer: true, manifest: { key: "example.recorded", scopes }, handler: () => new Response() }) : createClockifyEmulator;
    const twin = create({ role: "owner", userId: callers.owner, workspaceId, plan, decisions: "model", now: recordedAt, settings: workspaceSettings, rateLimit: false, seed: {
        users: Object.entries(callers).map(([role, userId]) => ({ id: userId, name: people.get(userId)?.name ?? role, email: people.get(userId)?.email ?? role + "@example.invalid", status: "ACTIVE",
            settings: { timeZone: timeZones[role] },
            // The team manager of the workspace manages two people, and neither of them is a caller (live-roles.json row 8).
            roles: roleBindings(role).map((binding) => binding.role === "TEAM_MANAGER" ? { ...binding, entities: [] } : binding),
            memberships: [{ userId, targetId: workspaceId, membershipType: "WORKSPACE", membershipStatus: "ACTIVE", ...rates[role] }] })),
        memberProfiles: Object.entries(callers).map(([role, userId]) => ({ id: userId, workCapacity: profiles[role].workCapacity, workingDays: profiles[role].workingDays })) } });
    const local = new Map(), recorded = new Map(), swap = (text, ids) => text.replace(id, (found) => ids.get(found) ?? found), began = Date.parse(recordedAt);
    return { rows, twin, async send({ role, method, observed, credential, request: { path, query, body }, response }) {
        const caller = role === "owner" ? twin : twin.asUser(callers[role], { settings: twin.settings });
        const init = { method, headers: scopes && credential === "installation token" ? { "X-Addon-Token": twin.authToken } : {} };
        // A request for approval says when it changed. The clock of Clockify and the one of the recorder differ by some tenths of a second.
        const changed = Date.parse(response?.status?.updatedAt);
        if (observed) await twin.advance(Math.max(0, (changed || began + observed.receivedMs) - twin.now()));
        if (/\/expenses(\/[0-9a-f]{24})?$/.test(path) && body) {
            init.body = new globalThis.FormData();
            for (const [key, value] of Object.entries(body)) init.body.append(key, swap(String(value), local));
        } else if (body) Object.assign(init, { body: swap(JSON.stringify(body), local), headers: { ...init.headers, "Content-Type": "application/json" } });
        // The recording holds the values of a repeated key as a list.
        const search = new URLSearchParams(Object.entries(query ?? {}).flatMap(([key, value]) => [value].flat().map((item) => [key, item])));
        const reply = await caller.fetch(swap(path + (search.size ? "?" + search : ""), local), init), text = await reply.text();
        const made = method === "POST" && reply.status < 300 && response?.id && JSON.parse(text).id;
        if (made) { local.set(response.id, made); recorded.set(made, response.id); }
        return { status: reply.status, body: text ? JSON.parse(swap(text, recorded)) : null };
    } };
}

/**
 * A reply without what a twin cannot repeat: the colours that Clockify picks, the internal IDs of the currencies, the order of the export
 * fields, the custom fields that the recorder left out, and the text that it masked in the recorded reply.
 */
export function comparable(value, recorded, key = "") {
    if (recorded === "redacted" && typeof value === "string" && value) return recorded;
    if (/color$/i.test(key) && value) return "(a colour)";
    if (key === "workspaceCurrencies") return value.map(({ code }) => code);
    if (key === "exportFields") return value.toSorted();
    if (Array.isArray(value)) return value.map((item, index) => comparable(item, recorded?.[index]));
    if (value === null || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).filter(([name]) => name !== "customFields").map(([name, item]) => [name, comparable(item, recorded?.[name], name)]));
}

// Clockify names the user or the workspace in this message at random (write-errors-repeat-owner.json rows 519 to 528).
const either = (message) => message?.replace(/^(Time entry (?:with ID \S+ )?doesn't belong to) (User|Workspace)$/, "$1 either");
export const same = (row, { status, body }) => status === row.status &&
    (status < 400 || (body?.code === row.response?.code && either(body?.message) === either(row.response?.message)));

/** Sends a session again and lists the judged rows that `right` does not accept, by default those with another status or refusal. */
export async function differences(name, judged = () => true, right = same) {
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
