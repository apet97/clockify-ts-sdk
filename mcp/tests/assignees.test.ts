import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";

import type { Context } from "../src/client.js";
import { buildServer } from "../src/server.js";

import { callGuarded } from "./guarded-call.js";

const ALICE = "aaaaaaaaaaaaaaaaaaaaaaaa";
const SAM1 = "cccccccccccccccccccccccc";
const SAM2 = "dddddddddddddddddddddddd";
const ME = "eeeeeeeeeeeeeeeeeeeeeeee";
const ENG = "ffffffffffffffffffffffff";
const OPS1 = "111111111111111111111111";
const OPS2 = "222222222222222222222222";
const NOBODY = "999999999999999999999999";

const period = { startDate: "2026-12-25", endDate: "2026-12-25" };
const HOLIDAY = "assign the holiday to";
const POLICY = "apply the policy to";
const TOOLS = [
    { name: "clockify_holidays_create", verb: HOLIDAY, args: { name: "Holiday", ...period } },
    { name: "clockify_holidays_update", verb: HOLIDAY, args: { holidayId: "hol-1" } },
    { name: "clockify_time_off_policies_create", verb: POLICY, args: { name: "PTO", timeUnit: "DAYS" } },
    { name: "clockify_time_off_policies_update", verb: POLICY, args: { policyId: "pol-1", hasExpiration: false } },
];

let client: Client;
let written: unknown[];

async function connect(): Promise<void> {
    written = [];
    const write = async (request: unknown) => {
        written.push(request);
        return { id: "row-1" };
    };
    const ctx = {
        workspaceId: "ws-1",
        client: {
            holidays: { create: write, update: write, list: async () => [] },
            timeOffPolicies: { create: write, update: write, get: async () => ({ id: "pol-1" }) },
            users: {
                list: async () => [
                    { id: ALICE, name: "Alice" },
                    { id: SAM1, name: "Sam" },
                    { id: SAM2, name: "Sam" },
                ],
                getCurrentUser: async () => ({ id: ME }),
            },
            userGroups: {
                list: async () => [
                    { id: ENG, name: "Engineering" },
                    { id: OPS1, name: "Ops" },
                    { id: OPS2, name: "Ops" },
                ],
            },
        },
    };
    const server = buildServer(ctx as never as Context, { statelessToolGroups: "all" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    client = new Client({ name: "test", version: "0.0.0" });
    await client.connect(clientTransport);
}

afterEach(() => client.close());

async function call(name: string, args: object): Promise<Record<string, unknown>> {
    await connect();
    const result = await callGuarded(client, { name, arguments: { ...args } });
    const [content] = result.content as Array<{ text: string }>;
    return JSON.parse(content?.text ?? "{}") as Record<string, unknown>;
}

describe.each(TOOLS)("$name", ({ name, verb, args }) => {
    it.each([
        ["userIds", "Nobody", "user", undefined],
        ["userIds", "Sam", "user", [SAM1, SAM2]],
        ["userIds", NOBODY, "user", undefined],
        ["userGroupIds", "Nobody", "group", undefined],
        ["userGroupIds", "Ops", "group", [OPS1, OPS2]],
    ])("asks about %s %s and writes nothing", async (field, ref, type, ids) => {
        const { action, clarification } = await call(name, { ...args, [field]: [ref] });
        expect(action).toBe(name);
        expect(clarification).toMatchObject({ field, question: expect.stringContaining(ref) as string });
        expect(clarification).toMatchObject({ question: expect.stringContaining(verb) as string });
        const { candidates = [] } = clarification as { candidates?: unknown[] };
        if (ids) expect(candidates).toMatchObject(ids.map((id) => ({ type, id })));
        expect(written).toEqual([]);
    });

    it("asks about the user before it asks about the group", async () => {
        const { clarification } = await call(name, { ...args, userIds: ["Nobody"], userGroupIds: ["Nobody"] });
        expect(clarification).toMatchObject({ field: "userIds" });
    });
});

describe.each(TOOLS.filter(({ name }) => name.endsWith("_create")))("$name", ({ name, args }) => {
    it("takes me for the current user and resolves names of users and groups", async () => {
        await call(name, { ...args, userIds: ["me", "Alice", ALICE], userGroupIds: ["Engineering"] });
        expect(written).toHaveLength(1);
        expect(JSON.stringify(written)).toContain(JSON.stringify([ME, ALICE]).slice(1, -1));
        expect(JSON.stringify(written)).toContain(JSON.stringify([ENG]));
    });
});
