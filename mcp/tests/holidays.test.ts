import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";

import type { Context } from "../src/client.js";
import { buildServer } from "../src/server.js";

import { callGuarded } from "./guarded-call.js";

let teardown: () => Promise<void> = async () => {};

afterEach(async () => {
    await teardown();
});

/** A holiday as the LIST read-back exposes it: assignment is FLAT (userIds). */
function existingHoliday(): Record<string, unknown> {
    return {
        id: "hol-1",
        name: "Christmas",
        datePeriod: { startDate: "2026-12-25", endDate: "2026-12-25" },
        occursAnnually: true,
        color: "#ff0000",
        userIds: ["u1", "u2"],
    };
}

function holidaysContext(captured: Record<string, unknown>, holiday = existingHoliday()): Context {
    return {
        workspaceId: "ws-1",
        client: {
            holidays: {
                list: async (req: unknown) => {
                    captured.list = req;
                    return [holiday];
                },
                update: async (req: unknown) => {
                    captured.update = req;
                    return { id: "hol-1", name: (req as { name?: string }).name };
                },
            },
            // holidays_update now resolves EXPLICIT replacement userIds through the
            // resolver (carried-forward existing ids pass through untouched). The
            // resolver matches a non-hex ref against listed ids first, so the short
            // ids these fixtures use must be listed.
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

async function connect(ctx: Context): Promise<Client> {
    const server = buildServer(ctx, { statelessToolGroups: "all" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: "test-harness", version: "0.0.0" });
    await client.connect(clientTransport);
    teardown = async () => {
        await client.close();
        await server.close();
    };
    return client;
}

function envelope(res: unknown): Record<string, unknown> {
    const text = (res as { content: Array<{ text: string }> }).content[0]?.text ?? "{}";
    return JSON.parse(text) as Record<string, unknown>;
}

describe("holidays color validation — matches projects.ts's PROJECT_COLOR_SCHEMA", () => {
    it("clockify_holidays_create rejects a non-hex color before touching the client", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(holidaysContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_holidays_create",
            arguments: {
                name: "Founders Day",
                startDate: "2026-09-01",
                endDate: "2026-09-01",
                color: "not-a-hex",
            },
        });
        expect(res.isError).toBe(true);
        expect(captured.list).toBeUndefined();
        expect(captured.update).toBeUndefined();
    });

    it("clockify_holidays_update rejects a non-hex color before the list-scan read", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(holidaysContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_holidays_update",
            arguments: { holidayId: "hol-1", color: "not-a-hex" },
        });
        expect(res.isError).toBe(true);
        expect(captured.list).toBeUndefined();
    });
});

describe("clockify_holidays_update — replace-safe (list-scan, full body, scope reconstruction)", () => {
    it("carries untouched fields forward and rebuilds the assignment as a CONTAINS filter", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(holidaysContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_holidays_update",
            arguments: { holidayId: "hol-1", name: "Xmas Day" },
        });
        expect(res.isError).toBeFalsy();
        // It must list (no single-GET route) to read the current holiday —
        // paged, so a holiday past row 50 is not a false "not found".
        expect(captured.list).toEqual({ workspaceId: "ws-1", page: 1, "page-size": 200 });
        const update = captured.update as Record<string, unknown>;
        expect(update.name).toBe("Xmas Day");
        // Untouched fields survive the full-replace PUT…
        expect(update.datePeriod).toEqual({ startDate: "2026-12-25", endDate: "2026-12-25" });
        expect(update.occursAnnually).toBe(true);
        expect(update.color).toBe("#ff0000");
        // …and the FLAT userIds are re-sent as a {contains,ids,status} filter.
        expect(update.users).toEqual({ contains: "CONTAINS", ids: ["u1", "u2"], status: "ALL" });
        expect(update.userIds).toBeUndefined();
        expect(envelope(res).ok).toBe(true);
    });

    it("fails closed when read-back omits required occursAnnually instead of inventing false", async () => {
        const captured: Record<string, unknown> = {};
        const { occursAnnually: _omitted, ...withoutRecurrence } = existingHoliday();
        const client = await connect(holidaysContext(captured, withoutRecurrence));

        const res = await callGuarded(client, {
            name: "clockify_holidays_update",
            arguments: { holidayId: "hol-1", name: "Xmas Day" },
        });

        expect(res.isError).toBe(true);
        expect(JSON.stringify(envelope(res))).toMatch(/occursAnnually.*missing or invalid/i);
        expect(captured.update).toBeUndefined();
    });

    it("lets explicit userIds replace the assignment", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(holidaysContext(captured));
        await callGuarded(client, {
            name: "clockify_holidays_update",
            arguments: { holidayId: "hol-1", userIds: ["u9"] },
        });
        const update = captured.update as Record<string, unknown>;
        expect(update.users).toEqual({ contains: "CONTAINS", ids: ["u9"], status: "ALL" });
    });

    it("keeps holiday assignment status ALL (not ACTIVE)", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(holidaysContext(captured));
        await callGuarded(client, {
            name: "clockify_holidays_update",
            arguments: { holidayId: "hol-1", name: "Xmas Day" },
        });
        const update = captured.update as Record<string, unknown>;
        // Holidays diverge from time-off policies: holidays send ALL.
        expect((update.users as { status: string }).status).toBe("ALL");
        expect((update.users as { status: string }).status).not.toBe("ACTIVE");
    });

    it("errors clearly instead of dropping a required assignment to nothing", async () => {
        const captured: Record<string, unknown> = {};
        // A holiday with no users/groups and not everyone-assigned.
        const noScope = {
            id: "hol-1",
            name: "Orphan",
            datePeriod: { startDate: "2026-01-01", endDate: "2026-01-01" },
            occursAnnually: false,
        };
        const client = await connect(holidaysContext(captured, noScope));
        const res = await callGuarded(client, {
            name: "clockify_holidays_update",
            arguments: { holidayId: "hol-1", name: "Still orphan" },
        });
        expect(res.isError).toBe(true);
        expect(captured.update).toBeUndefined();
        const env = envelope(res);
        expect(JSON.stringify(env)).toContain("no resolvable user/group assignment");
        // "provide" is an invalid_request matcher token — the caller-input
        // problem must not fall through to the generic catch-all code.
        expect((env.error as { code?: string }).code).toBe("invalid_request");
    });

    it("preserves the existing endDate when only startDate moves on a multi-day holiday", async () => {
        const captured: Record<string, unknown> = {};
        // A 3-day holiday (Dec 24–26). Moving only the start must NOT collapse it
        // to a single day — regression for the `?? args.startDate` fallback that
        // discarded the existing endDate on a start-only edit.
        const multiDay = {
            id: "hol-1",
            name: "Winter break",
            datePeriod: { startDate: "2026-12-24", endDate: "2026-12-26" },
            occursAnnually: false,
            userIds: ["u1"],
        };
        const client = await connect(holidaysContext(captured, multiDay));
        const res = await callGuarded(client, {
            name: "clockify_holidays_update",
            arguments: { holidayId: "hol-1", startDate: "2026-12-23" },
        });
        expect(res.isError).toBeFalsy();
        const update = captured.update as Record<string, unknown>;
        expect(update.datePeriod).toEqual({ startDate: "2026-12-23", endDate: "2026-12-26" });
    });

    it("preserves an everyone-assigned holiday without inventing a filter", async () => {
        const captured: Record<string, unknown> = {};
        const everyone = {
            id: "hol-1",
            name: "All-staff",
            datePeriod: { startDate: "2026-01-01", endDate: "2026-01-01" },
            occursAnnually: false,
            everyoneIncludingNew: true,
        };
        const client = await connect(holidaysContext(captured, everyone));
        const res = await callGuarded(client, {
            name: "clockify_holidays_update",
            arguments: { holidayId: "hol-1", name: "All staff day" },
        });
        expect(res.isError).toBeFalsy();
        const update = captured.update as Record<string, unknown>;
        expect(update.everyoneIncludingNew).toBe(true);
        expect(update.users).toBeUndefined();
        expect(update.userGroups).toBeUndefined();
    });

    it("rejects a missing holiday during preview before issuing a token", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(holidaysContext(captured));

        const res = await callGuarded(client, {
            name: "clockify_holidays_update",
            arguments: { holidayId: "missing", name: "Replacement" },
        });

        expect(res.isError).toBe(true);
        expect(JSON.stringify(envelope(res))).toMatch(/holiday missing.*not found/i);
        expect(captured.update).toBeUndefined();
    });

    it("rejects an explicit update name above the live 50-character limit", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(holidaysContext(captured));

        const res = await callGuarded(client, {
            name: "clockify_holidays_update",
            arguments: { holidayId: "hol-1", name: "x".repeat(51) },
        });

        expect(res.isError).toBe(true);
        expect(captured.list).toBeUndefined();
        expect(captured.update).toBeUndefined();
    });

    it("fails before mutation when a preserved create-length name exceeds the update limit", async () => {
        const captured: Record<string, unknown> = {};
        const longName = { ...existingHoliday(), name: "x".repeat(51) };
        const client = await connect(holidaysContext(captured, longName));

        const res = await callGuarded(client, {
            name: "clockify_holidays_update",
            arguments: { holidayId: "hol-1", color: "#00ff00" },
        });

        expect(res.isError).toBe(true);
        expect(JSON.stringify(envelope(res))).toMatch(/at most 50 characters/i);
        expect(captured.update).toBeUndefined();
    });

    it.each([
        ["name", { ...existingHoliday(), name: undefined }],
        ["startDate", { ...existingHoliday(), datePeriod: { endDate: "2026-12-25" } }],
        ["endDate", { ...existingHoliday(), datePeriod: { startDate: "2026-12-25" } }],
    ])("rejects malformed current %s before mutation", async (field, holiday) => {
        const captured: Record<string, unknown> = {};
        const client = await connect(holidaysContext(captured, holiday));

        const res = await callGuarded(client, {
            name: "clockify_holidays_update",
            arguments: { holidayId: "hol-1", color: "#00ff00" },
        });

        expect(res.isError).toBe(true);
        expect(JSON.stringify(envelope(res))).toContain(String(field));
        expect(captured.update).toBeUndefined();
    });

    it("rejects an identical replacement as a no-op during preview", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(holidaysContext(captured));

        const res = await callGuarded(client, {
            name: "clockify_holidays_update",
            arguments: { holidayId: "hol-1", name: "Christmas" },
        });

        expect(res.isError).toBe(true);
        expect((envelope(res).error as { code: string }).code).toBe("invalid_request");
        expect(JSON.stringify(envelope(res))).toMatch(/no-op/i);
        expect(captured.update).toBeUndefined();
    });
});

describe("holidays pagination (list scan walks every page)", () => {
    function pagedContext(captured: Record<string, unknown>): Context {
        const filler = Array.from({ length: 200 }, (_, i) => ({
            id: `h-${i}`,
            name: `Filler ${i}`,
            datePeriod: { startDate: "2026-01-01", endDate: "2026-01-01" },
            occursAnnually: false,
            userIds: ["u1"],
        }));
        return {
            workspaceId: "ws-1",
            client: {
                holidays: {
                    list: async (req: { page?: number }) => {
                        captured.lastList = req;
                        return (req?.page ?? 1) >= 2 ? [existingHoliday()] : filler;
                    },
                    update: async (req: unknown) => {
                        captured.update = req;
                        return { id: "hol-1", name: (req as { name?: string }).name };
                    },
                },
                users: {
                    list: async () => [
                        { id: "u1", name: "User One" },
                        { id: "u2", name: "User Two" },
                    ],
                    getCurrentUser: async () => ({ id: "me-1" }),
                },
                userGroups: { list: async () => [] },
            } as never,
        };
    }

    it("clockify_holidays_update finds a holiday past page 1 instead of a false not-found", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(pagedContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_holidays_update",
            arguments: { holidayId: "hol-1", name: "Xmas Day" },
        });
        expect(res.isError).toBeFalsy();
        expect((captured.update as { name?: string }).name).toBe("Xmas Day");
    });

    it("clockify_holidays_list walks every page so 'all holidays' means all", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(pagedContext(captured));
        const res = await client.callTool({ name: "clockify_holidays_list", arguments: {} });
        const env = envelope(res);
        expect((env.meta as { count?: number }).count).toBe(201);
        expect((env.data as unknown[]).length).toBe(201);
    });
});
