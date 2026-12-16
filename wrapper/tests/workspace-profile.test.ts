import { describe, expect, it } from "vitest";

import { createClockifyClient } from "../create-client.js";
import { DAYS_OF_WEEK } from "../requests.js";
import { readWorkspaceAccess } from "../workspace-access.js";
import { workspaceProfile } from "../workspace-profile.js";

const workspaceId = "workspace";
const preferences = { timeZone: "Europe/Belgrade", dateFormat: "DD/MM/YYYY", timeFormat: "HOUR24" };
const viewer = { id: "viewer", settings: preferences };
const workspace = { id: workspaceId };
const unknown = { kind: "unknown" };

function local(user: unknown, space: unknown) {
    const requests: Request[] = [];
    const client = createClockifyClient({
        apiKey: "mock",
        maxRetries: 0,
        fetch: async (input, init) => {
            const request = new Request(input, init);
            requests.push(request);
            const body = new URL(request.url).pathname.endsWith("/user") ? user : space;
            return body instanceof Response ? body : Response.json(body);
        },
    });
    return { client, requests };
}

function profile(settings: object = {}, fields: object = {}) {
    const { client } = local({ ...viewer, settings: { ...preferences, ...settings } }, { ...workspace, ...fields });
    return workspaceProfile(client, workspaceId);
}

describe("workspaceProfile", () => {
    it("reads only the current user and requested workspace with the same request options", async () => {
        const settings = { ...preferences, weekStart: "SUNDAY", lang: "sr_Latn_RS" };
        const space = {
            ...workspace,
            name: "Team",
            features: ["EXPENSES", "INVOICING"],
            currencies: [{ code: "USD" }, { isDefault: true, code: "RSD" }],
            hourlyRate: { currency: "GBP" },
            costRate: { currency: "EUR" },
            workspaceSettings: {
                weekStart: "TUESDAY", numberFormat: "PERIOD_COMMA", currencyFormat: "VALUE_SPACE_CURRENCY",
                adminOnlyPages: ["TEAM"], forceTags: true, onlyAdminsCreateTask: false,
            },
        };
        const { client, requests } = local({ ...viewer, settings }, space);
        const result = await workspaceProfile(client, workspaceId, { headers: { "x-trace": "profile" } });
        expect(requests.map(request => {
            const { pathname, search } = new URL(request.url);
            return [request.method, pathname + search, request.headers.get("x-trace")];
        }).sort()).toEqual([
            ["GET", "/api/v1/user?include-memberships=false", "profile"],
            ["GET", "/api/v1/workspaces/workspace", "profile"],
        ]);
        expect(result).toStrictEqual({
            workspaceId,
            workspaceName: { kind: "known", value: "Team" },
            features: { kind: "known", value: space.features },
            access: { kind: "known", value: readWorkspaceAccess(space) },
            ...preferences,
            weekStart: { value: "SUNDAY", source: "user" },
            locale: { value: "sr-Latn_RS", source: "user" },
            defaultCurrency: { kind: "known", value: "RSD", source: "default-currency" },
            currencyFormat: { value: "VALUE_SPACE_CURRENCY", source: "workspace" },
            numberFormat: { kind: "known", value: "PERIOD_COMMA", source: "workspace" },
        });
    });

    it("distinguishes defaults from facts the workspace did not report", async () => {
        await expect(profile()).resolves.toStrictEqual({
            workspaceId,
            workspaceName: unknown,
            features: unknown,
            access: unknown,
            ...preferences,
            weekStart: { value: "MONDAY", source: "default" },
            locale: { value: "en", source: "default" },
            defaultCurrency: unknown,
            currencyFormat: { value: "CURRENCY_SPACE_VALUE", source: "default" },
            numberFormat: unknown,
        });
    });

    it("keeps malformed optional facts unknown", async () => {
        const result = await profile({}, {
            name: 12, features: ["EXPENSES", null], workspaceSettings: [], currencies: {},
        });
        expect(result).toMatchObject({
            workspaceName: unknown, features: unknown, access: unknown,
            defaultCurrency: unknown, numberFormat: unknown,
        });
    });

    it.each(DAYS_OF_WEEK)("uses %s from the workspace when the user setting is empty", async day => {
        const result = await profile({ weekStart: "" }, { workspaceSettings: { weekStart: day } });
        expect(result.weekStart).toEqual({ value: day, source: "workspace" });
    });

    it("keeps the source of a reported value that equals a default", async () => {
        const result = await profile({ weekStart: "MONDAY", lang: "en", timeFormat: "HOUR12" }, {
            workspaceSettings: { weekStart: "unused", currencyFormat: "CURRENCY_SPACE_VALUE" },
        });
        expect(result).toMatchObject({
            weekStart: { value: "MONDAY", source: "user" },
            timeFormat: "HOUR12",
            locale: { value: "en", source: "user" },
            currencyFormat: { value: "CURRENCY_SPACE_VALUE", source: "workspace" },
        });
    });

    it("does not infer a currency, permission or number format from empty values", async () => {
        const result = await profile({ weekStart: "", lang: "" }, {
            name: "", features: [], currencies: [{ code: "EUR", isDefault: false }],
            hourlyRate: { currency: "" }, costRate: { currency: " " },
            workspaceSettings: { weekStart: "", numberFormat: "", currencyFormat: "" },
        });
        expect(result).toMatchObject({
            workspaceName: unknown, features: unknown,
            access: { kind: "known", value: { onlyAdminsCreateTaskKnown: false } },
            weekStart: { value: "MONDAY", source: "default" },
            locale: { value: "en", source: "default" },
            defaultCurrency: unknown, numberFormat: unknown,
            currencyFormat: { value: "CURRENCY_SPACE_VALUE", source: "default" },
        });
    });

    it.each([
        [{ currencies: [{ code: "USD" }], hourlyRate: { currency: "GBP" }, costRate: { currency: "EUR" } }, "GBP", "hourly-rate"],
        [{ currencies: [{ isDefault: true }], costRate: { currency: "CAD" } }, "CAD", "cost-rate"],
        [{ currencies: [null, { code: "EUR", isDefault: "false" }], hourlyRate: { currency: "AUD" } }, "AUD", "hourly-rate"],
        [{ currencies: [{ isDefault: true, code: null }], hourlyRate: { currency: "RON" } }, "RON", "hourly-rate"],
        [{ hourlyRate: { currency: null }, costRate: { currency: "CHF" } }, "CHF", "cost-rate"],
    ] as const)("selects the first non-null currency in order %#", async (fields, value, source) => {
        expect((await profile({}, fields)).defaultCurrency).toStrictEqual({ kind: "known", value, source });
    });

    it.each([
        { currencies: [{ isDefault: true, code: " " }], hourlyRate: { currency: "GBP" } },
        { hourlyRate: { currency: "" }, costRate: { currency: "CHF" } },
        { hourlyRate: { currency: 123 }, costRate: { currency: "CHF" } },
    ])("keeps a blank or invalid currency unknown instead of using a lower priority rate %#", async fields => {
        expect((await profile({}, fields)).defaultCurrency).toStrictEqual(unknown);
    });

    it.each(["COMMA_PERIOD", "PERIOD_COMMA", "SPACE_COMMA", "QUOTATION_MARK_PERIOD"])(
        "keeps the workspace number format %s", async value => {
            const result = await profile({}, { workspaceSettings: { numberFormat: value } });
            expect(result.numberFormat).toStrictEqual({ kind: "known", value, source: "workspace" });
        },
    );

    it.each([
        [{ weekStart: "monday" }, { weekStart: "FRIDAY" }],
        [{}, { weekStart: "FUNDAY" }],
        [{ weekStart: 4 }, {}],
    ])("rejects an invalid selected weekday %#", async (user, workspaceSettings) => {
        await expect(profile(user, { workspaceSettings })).rejects.toThrow(/weekStart/);
    });

    it("rejects a blank workspace ID before either read", async () => {
        const { client, requests } = local(viewer, workspace);
        await expect(workspaceProfile(client, " ")).rejects.toThrow(/workspace ID/);
        expect(requests).toHaveLength(0);
    });

    it.each([{}, { id: "" }, { id: " " }, { id: 1 }, null])("requires an identified viewer %#", async user => {
        await expect(workspaceProfile(local(user, workspace).client, workspaceId)).rejects.toThrow(/current user/);
    });

    it.each([{}, { id: "other" }, null])("requires a matching workspace %#", async space => {
        await expect(workspaceProfile(local(viewer, space).client, workspaceId)).rejects.toThrow(/requested workspace/);
    });

    it.each([undefined, null, {}])("requires user settings %#", async settings => {
        const { client } = local({ ...viewer, settings }, workspace);
        await expect(workspaceProfile(client, workspaceId)).rejects.toThrow(/profile/);
    });

    it.each(Object.keys(preferences))("requires a nonblank %s", async key => {
        for (const value of [undefined, "", " ", 1]) {
            await expect(profile({ [key]: value })).rejects.toThrow(key);
        }
    });

    it.each([
        { status: 206 },
        { headers: { "Content-Range": "bytes 0-9/20" } },
        { headers: { "Last-Page": "false" } },
        { headers: { "Last-Page": "unknown" } },
    ] as const)("refuses partial user and workspace records %#", async init => {
        const user = local(Response.json(viewer, init), workspace);
        const space = local(viewer, Response.json(workspace, init));
        await expect(workspaceProfile(user.client, workspaceId)).rejects.toThrow("incomplete record");
        await expect(workspaceProfile(space.client, workspaceId)).rejects.toThrow("incomplete record");
    });

    it("propagates the provider's refusal", async () => {
        const { client } = local(viewer, Response.json({ message: "Denied" }, { status: 403 }));
        await expect(workspaceProfile(client, workspaceId)).rejects.toMatchObject({ statusCode: 403 });
    });
});
