import { describe, expect, expectTypeOf, it } from "vitest";

import {
    AUDIT_LOG_ACTIONS,
    DAYS_OF_WEEK,
    defined,
    SHARED_REPORT_TYPES,
    typedApprovalRequest,
    type AuditLogAction,
    type ClockifyApi,
    type ClockifyRequestBody,
    type SharedReportType,
} from "../requests.js";

describe("request type exports", () => {
    it("extracts the body-envelope arm for incremental request builders", () => {
        const body = {
            name: "Acme",
            note: "preferred",
        } satisfies ClockifyRequestBody<ClockifyApi.ClientCreate>;

        expect(body).toEqual({ name: "Acme", note: "preferred" });
    });

    it("keeps the audit action value and type exports aligned", () => {
        const action: AuditLogAction = AUDIT_LOG_ACTIONS[0];

        expect(AUDIT_LOG_ACTIONS).toContain(action);
    });

    it("lists every weekday and shared report type of the API", () => {
        expectTypeOf<(typeof DAYS_OF_WEEK)[number]>().toEqualTypeOf<ClockifyApi.DayOfWeek>();
        expectTypeOf<(typeof SHARED_REPORT_TYPES)[number]>().toEqualTypeOf<SharedReportType>();
        expect(DAYS_OF_WEEK).toHaveLength(7);
        expect(SHARED_REPORT_TYPES).toHaveLength(19);
    });
});

it("puts an approval type in the path position that carries it", () => {
    const body = { periodStart: "2026-01-01T00:00:00Z" };
    expect(typedApprovalRequest({ workspaceId: "w", type: "EXPENSE", body })).toEqual({
        workspaceId: "w",
        approvalRequestId: "EXPENSE",
        body,
    });
});

describe("defined", () => {
    it("drops undefined members at every depth and keeps everything else", () => {
        const file = new Blob(["x"]);
        const at = new Date(0);
        const input = { a: undefined, b: null, c: 0, d: "", e: false, list: [{ f: undefined, g: 1 }, null], file, at };
        expect(defined(input)).toStrictEqual({ b: null, c: 0, d: "", e: false, list: [{ g: 1 }, null], file, at });
        expect(defined(input).file).toBe(file);
        expect(defined(input).at).toBe(at);
        expect(input).toHaveProperty("a", undefined);
    });

    it.each([undefined, null, 1, "text", true])("returns %s as it is", (value) => {
        expect(defined(value)).toBe(value);
    });

    it("turns optional-or-undefined members into optional ones", () => {
        const value: { name: string; note?: string | undefined; tags?: { id?: string | undefined }[] | undefined } = {
            name: "n",
        };
        const exact = defined(value);
        expectTypeOf(exact).toMatchTypeOf<{ name: string; note?: string; tags?: { id?: string }[] }>();
        expect(exact).toStrictEqual({ name: "n" });
    });
});
