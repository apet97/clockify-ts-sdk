import { expectTypeOf, test } from "vitest";

import { createClockifyClient, type ClockifyClient } from "../../create-client.js";
import { invoiceUpdateBodyFromExisting } from "../../invoice-body.js";
import type { ClockifyRequestBody } from "../../requests.js";
import { wrapResource } from "../../scoped-client.js";
import type * as ClockifyApi from "../../src/api/index.js";

test("createClockifyClient with explicit apiKey returns ClockifyClient", () => {
    const c = createClockifyClient({ apiKey: "x" });
    expectTypeOf(c).toEqualTypeOf<ClockifyClient>();
});

test("createClockifyClient with explicit addonToken returns ClockifyClient", () => {
    const c = createClockifyClient({ addonToken: "x" });
    expectTypeOf(c).toEqualTypeOf<ClockifyClient>();
});

test("createClockifyClient with no arguments returns ClockifyClient (env fallback)", () => {
    const c = createClockifyClient();
    expectTypeOf(c).toEqualTypeOf<ClockifyClient>();
});

test("createClockifyClient with empty options returns ClockifyClient (env fallback)", () => {
    const c = createClockifyClient({});
    expectTypeOf(c).toEqualTypeOf<ClockifyClient>();
});

test("createClockifyClient rejects apiKey + addonToken simultaneously", () => {
    // @ts-expect-error: apiKey and addonToken are mutually exclusive
    createClockifyClient({ apiKey: "x", addonToken: "y" });
});

test("createClockifyClient does not expose the generated service routing map", () => {
    createClockifyClient({
        apiKey: "x",
        // @ts-expect-error: use the validated routing option instead
        serviceBaseUrls: { regular: "https://api.clockify.me/api/v1" },
    });
});

test("createClockifyClient owns authentication instead of accepting a second provider", () => {
    createClockifyClient({
        apiKey: "x",
        // @ts-expect-error: construct ClockifyApiClient directly for custom/no auth
        auth: false,
    });
});

test("an update of a shared report needs its name alone, and a call with a type and a filter still compiles", () => {
    type Body = ClockifyRequestBody<ClockifyApi.UpdateSharedReportsRequest>;
    expectTypeOf<{ name: string }>().toExtend<Body>();
    expectTypeOf<{ name: string; type: "SUMMARY"; filter: ClockifyApi.SharedReportFilter }>().toExtend<Body>();
    expectTypeOf<{ isPublic: boolean }>().not.toExtend<Body>();
});

test("a publication refuses a user filter of null, which published the drafts of another person too, and the capacity totals take it", () => {
    type Publish = ClockifyApi.PublishAssignmentsRequest;
    type Dates = { start: string; end: string };
    expectTypeOf<Dates>().toExtend<Publish>();
    expectTypeOf<Dates & { userFilter: null }>().not.toExtend<Publish>();
    expectTypeOf<Dates & { search: null; userGroupFilter: null }>().toExtend<Publish>();
    expectTypeOf<Dates & { userFilter: null }>().toExtend<ClockifyApi.UserCapacityTotalsRequest>();
});

test("createClockifyClient accepts enhancement options alongside auth", () => {
    const c = createClockifyClient({
        apiKey: "x",
        userAgent: "my-app/1.0",
        requestId: false,
        retryPolicy: { maxRetries: 5 },
        hooks: {
            beforeRequest: ({ url }) => {
                expectTypeOf(url).toEqualTypeOf<string>();
            },
        },
    });
    expectTypeOf(c).toEqualTypeOf<ClockifyClient>();
});

test("createClockifyClient exposes only the precise alternate HTTPS host opt-in", () => {
    createClockifyClient({
        apiKey: "x",
        environment: "https://clockify-proxy.example.com/api/v1",
        allowNonClockifyHttpsHost: true,
    });

    createClockifyClient({
        apiKey: "x",
        // @ts-expect-error: removed in 1.0; use allowNonClockifyHttpsHost
        allowInsecureBaseUrl: true,
    });
});

declare const workspaceId: string;
declare const invoiceId: string;
test("scoping fills only workspaceId", () => {
    const ws = createClockifyClient().workspace(workspaceId);
    void ws.projects.list();
    void ws.projects.create({ name: "Quarterly reporting" });
    // @ts-expect-error The scoped request still needs a name or a body.
    void ws.projects.create();
    const optional = wrapResource(
        { run: (_request?: { workspaceId: string; name: string }) => true },
        workspaceId,
    );
    optional.run();
    optional.run({ name: "Quarterly reporting" });
    // @ts-expect-error If supplied, the request still needs a name.
    optional.run({});
});

test("invoice GET results can be patched and PUT", async () => {
    const client = createClockifyClient();
    const invoice = await client.invoices.get({ workspaceId, invoiceId });
    const body = invoiceUpdateBodyFromExisting(invoice, { note: "Reviewed" });
    await client.invoices.update({ workspaceId, invoiceId, body });
});

test("one paging helper takes the page number of every list", () => {
    const client = createClockifyClient();
    const paged = { workspaceId, page: 1 as number };
    void client.projects.list(paged);
    void client.timeOffPolicies.list(paged);
    const changes = { ...paged, limit: 50 as number, type: ["TAGS" as const] };
    void client.entityChangesExperimental.listCreated(changes);
    void client.entityChangesExperimental.listUpdated(changes);
    void client.entityChangesExperimental.listDeleted(changes);
});

test("every time entry type has the same values", () => {
    expectTypeOf<ClockifyApi.TimeEntry["type"]>().toEqualTypeOf<ClockifyApi.TimeEntryType>();
    expectTypeOf<NonNullable<ClockifyApi.TimeEntriesTimeEntry["type"]>>().toEqualTypeOf<ClockifyApi.TimeEntryType>();
    expectTypeOf<NonNullable<ClockifyApi.TimeEntryDtoImplV1["type"]>>().toEqualTypeOf<ClockifyApi.TimeEntryType>();
    expectTypeOf<NonNullable<ClockifyApi.TimeEntryWithRatesDtoV1["type"]>>().toEqualTypeOf<ClockifyApi.TimeEntryType>();
});

test("the roles of a user and the reply to a role grant are typed", async () => {
    const client = createClockifyClient();
    const [user] = await client.users.list({ workspaceId, "include-roles": true });
    const role = user!.roles![0]!;
    expectTypeOf(role.role).toEqualTypeOf<"WORKSPACE_OWN" | "WORKSPACE_ADMIN" | "TEAM_MANAGER" | "PROJECT_MANAGER">();
    // No recording shows what else a role holds, so the compiler asks for a check.
    expectTypeOf(role.entities).toBeUnknown();
    const grant = {} as ClockifyApi.RoleAssignmentDtoV1;
    expectTypeOf(grant.role!.id).toEqualTypeOf<string | undefined>();
    expectTypeOf(grant.role!.source!.type).toEqualTypeOf<"USER_GROUP" | undefined>();
});

test("createClockifyClient has no `logging` option: `debug` and `hooks` report the calls", () => {
    // @ts-expect-error: the option was removed
    createClockifyClient({ apiKey: "x", logging: { level: "debug" } });
});
