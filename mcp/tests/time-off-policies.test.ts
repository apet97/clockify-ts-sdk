import { describe, expect, it } from "vitest";

import type { Context } from "../src/client.js";

import { callGuarded } from "./guarded-call.js";
import { connectEach, envelope } from "./harness.js";
import { policyRecord } from "./records.js";

const connect = connectEach();

function existingPolicy(): Record<string, unknown> {
    return {
        ...policyRecord(),
        id: "pol-1",
        name: "PTO",
        color: "#00ff00",
        negativeBalance: {
            amount: 5,
            amountValidForTimeUnit: false,
            period: "YEAR",
            shouldReset: false,
            timeUnit: "DAYS",
        },
        allowHalfDay: false,
        allowNegativeBalance: true,
        approve: {
            requiresApproval: false,
            specificMembers: false,
            teamManagers: false,
            userIds: [],
        },
        archived: false,
        everyoneIncludingNew: false,
        icon: "UMBRELLA",
        userIds: ["u1", "u2"],
        userGroupIds: ["g1"],
    };
}

function policiesContext(captured: Record<string, unknown>, policy = existingPolicy(), answer: object = {}): Context {
    return {
        workspaceId: "ws-1",
        client: {
            timeOffPolicies: {
                list: async (req: unknown) => {
                    captured.list = req;
                    return [{ id: "pol-1" }, { id: "pol-2" }];
                },
                get: async (req: unknown) => {
                    captured.get = req;
                    return policy;
                },
                update: async (req: unknown) => {
                    captured.update = req;
                    return { id: "pol-1", ...answer };
                },
                create: async (req: unknown) => {
                    captured.create = req;
                    return { id: "pol-9" };
                },
                updateStatus: async (req: unknown) => {
                    captured.updateStatus = req;
                    return { id: "pol-1", archived: true };
                },
            },
            users: {
                list: async () => [
                    { id: "u1", name: "User One" },
                    { id: "u2", name: "User Two" },
                    { id: "u9", name: "User Nine" },
                ],
                getCurrentUser: async () => ({ id: "me-1" }),
            },
            userGroups: {
                list: async () => [{ id: "g1", name: "Group One" }],
            },
        } as never,
    };
}

describe("clockify_time_off_policies_list — query-string page form", () => {
    it("sends page as a number and kebab page-size (the GET serializes to query, not a body whitelist)", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(policiesContext(captured));
        const res = await client.callTool({
            name: "clockify_time_off_policies_list",
            arguments: {},
        });
        expect(res.isError).toBeFalsy();
        const list = captured.list as Record<string, unknown>;
        expect(list.workspaceId).toBe("ws-1");
        expect(list.page).toBe(1);
        expect(list["page-size"]).toBe(50);
    });
});

describe("clockify_time_off_policies_update — replace-safe, flat body, scope reconstruction", () => {
    it("GET-then-PUTs the full body and rebuilds scope as a CONTAINS filter (flat, not nested)", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(policiesContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_time_off_policies_update",
            arguments: { policyId: "pol-1", hasExpiration: true, name: "Vacation" },
        });
        expect(res.isError).toBeFalsy();
        expect(captured.get).toEqual({ workspaceId: "ws-1", policyId: "pol-1" });
        const update = captured.update as Record<string, unknown>;
        expect(update.body).toBeUndefined();
        expect(update.name).toBe("Vacation");
        expect(update.color).toBe("#00ff00");
        expect(update.negativeBalance).toEqual({
            amount: 5,
            amountValidForTimeUnit: false,
            period: "YEAR",
            shouldReset: false,
            timeUnit: "DAYS",
        });
        expect(update.allowHalfDay).toBe(false);
        expect(update.allowNegativeBalance).toBe(true);
        expect(update.approve).toEqual({
            requiresApproval: false,
            specificMembers: false,
            teamManagers: false,
            userIds: [],
        });
        expect(update.everyoneIncludingNew).toBe(false);
        expect(update.hasExpiration).toBe(true);
        expect(update.users).toEqual({ contains: "CONTAINS", ids: ["u1", "u2"], status: "ACTIVE" });
        expect(update.userGroups).toEqual({ contains: "CONTAINS", ids: ["g1"], status: "ACTIVE" });
        expect(update.userIds).toBeUndefined();
        expect(update.workspaceId).toBe("ws-1");
        expect(update.policyId).toBe("pol-1");
    });

    it.each([
        ["is still for everyone", { everyoneIncludingNew: true, userIds: ["u1", "u2", "u9"], userGroupIds: ["g1"] }, ["everyoneIncludingNew: true"]],
        ["has other users and groups", { everyoneIncludingNew: false, userIds: ["u1", "u9"], userGroupIds: [] }, ["2 users", "0 user groups"]],
        ["has the named scope in another order", { everyoneIncludingNew: false, userIds: ["u9"], userGroupIds: ["g1"] }, []],
        ["names no scope", {}, []],
    ])("compares the scope in Clockify's answer with the one that was sent, when the policy %s", async (_case, answer, kept) => {
        const client = await connect(policiesContext({}, existingPolicy(), answer));
        const res = await callGuarded(client, {
            name: "clockify_time_off_policies_update",
            arguments: { policyId: "pol-1", hasExpiration: true, userIds: ["u9"] },
        });
        const { ok, warnings = [] } = envelope(res) as { ok: boolean; warnings?: { code: string; message: string }[] };
        expect(ok).toBe(true);
        expect(warnings.map(({ code }) => code)).toEqual(kept.map(() => "value_not_kept"));
        kept.forEach((text, index) => { expect(warnings[index]?.message).toContain(text); });
    });

    it("lets explicit userIds replace the scope", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(policiesContext(captured));
        await callGuarded(client, {
            name: "clockify_time_off_policies_update",
            arguments: { policyId: "pol-1", hasExpiration: true, userIds: ["u9"] },
        });
        const update = captured.update as Record<string, unknown>;
        expect(update.users).toEqual({ contains: "CONTAINS", ids: ["u9"], status: "ACTIVE" });
    });

    it("sends status ACTIVE (not ALL) for the policy scope filter", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(policiesContext(captured));
        await callGuarded(client, {
            name: "clockify_time_off_policies_update",
            arguments: { policyId: "pol-1", hasExpiration: true, name: "Vacation" },
        });
        const update = captured.update as Record<string, unknown>;
        expect((update.users as { status: string }).status).toBe("ACTIVE");
        expect((update.users as { status: string }).status).not.toBe("ALL");
        expect((update.userGroups as { status: string }).status).toBe("ACTIVE");
        expect((update.userGroups as { status: string }).status).not.toBe("ALL");
    });

    it("sends the same values again, because the stored expiration is unknown", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(policiesContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_time_off_policies_update",
            arguments: { policyId: "pol-1", hasExpiration: false, name: "PTO" },
        });
        expect(res.isError).toBeFalsy();
        expect(captured.update).toMatchObject({ name: "PTO", hasExpiration: false });
    });

    it("refuses a call that does not say whether the balance expires", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(policiesContext(captured));
        const res = await client.callTool({
            name: "clockify_time_off_policies_update",
            arguments: { policyId: "pol-1", name: "Vacation", dry_run: true },
        });
        expect(res.isError).toBe(true);
        expect(JSON.stringify(res.structuredContent)).toContain("hasExpiration");
        expect(captured).toEqual({});
    });

    it("rejects missing required replacement state before mutation", async () => {
        const captured: Record<string, unknown> = {};
        const incomplete = existingPolicy();
        delete incomplete.allowHalfDay;
        const client = await connect(policiesContext(captured, incomplete));
        const res = await callGuarded(client, {
            name: "clockify_time_off_policies_update",
            arguments: { policyId: "pol-1", hasExpiration: true, name: "Vacation" },
        });
        expect(res.isError).toBe(true);
        expect(captured.update).toBeUndefined();
    });
});

describe("clockify_time_off_policies_create — flat body + scope", () => {
    it("spreads the body fields flat and sends scope as a CONTAINS filter", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(policiesContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_time_off_policies_create",
            arguments: { name: "Sick", timeUnit: "DAYS", userIds: ["u1"] },
        });
        expect(res.isError).toBeFalsy();
        const create = captured.create as Record<string, unknown>;
        expect(create.body).toBeUndefined();
        expect(create.name).toBe("Sick");
        expect(create.timeUnit).toBe("DAYS");
        expect(create.users).toEqual({ contains: "CONTAINS", ids: ["u1"], status: "ACTIVE" });
    });

    it("sends status ACTIVE on create scope, not ALL", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(policiesContext(captured));
        await callGuarded(client, {
            name: "clockify_time_off_policies_create",
            arguments: { name: "Sick", timeUnit: "HOURS", userIds: ["u1"], userGroupIds: ["g1"] },
        });
        const create = captured.create as Record<string, unknown>;
        expect((create.users as { status: string }).status).toBe("ACTIVE");
        expect((create.userGroups as { status: string }).status).toBe("ACTIVE");
    });

    // Clockify answers 400 "At least one user or user group must be assigned" (live-null-fields.json row 362).
    it("says that it needs users or user groups", async () => {
        const { tools } = await (await connect(policiesContext({}))).listTools();
        expect(tools.find(({ name }) => name === "clockify_time_off_policies_create")!.description).toContain("Needs userIds or userGroupIds.");
    });

    it("asks for the time unit, which Clockify requires", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(policiesContext(captured));
        const res = await client.callTool({
            name: "clockify_time_off_policies_create",
            arguments: { name: "Sick", userIds: ["u1"], dry_run: true },
        });
        expect(res.isError).toBe(true);
        expect(JSON.stringify(res)).toContain("timeUnit");
        expect(captured.create).toBeUndefined();
    });
});

describe("clockify_time_off_policies_archive — maps the boolean to the wire {status} field", () => {
    it("sends status ARCHIVED (not archived) when archived is true", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(policiesContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_time_off_policies_archive",
            arguments: { policyId: "pol-1", archived: true },
        });
        expect(res.isError).toBeFalsy();
        const sent = captured.updateStatus as {
            workspaceId: string;
            policyId: string;
            body: Record<string, unknown>;
        };
        expect(sent.workspaceId).toBe("ws-1");
        expect(sent.policyId).toBe("pol-1");
        expect(sent.body).toEqual({ status: "ARCHIVED" });
        expect(sent.body.archived).toBeUndefined();
    });

    it("sends status ACTIVE when archived is false", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(policiesContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_time_off_policies_archive",
            arguments: { policyId: "pol-1", archived: false },
        });
        expect(res.isError).toBeFalsy();
        const sent = captured.updateStatus as { body: Record<string, unknown> };
        expect(sent.body).toEqual({ status: "ACTIVE" });
    });
});
