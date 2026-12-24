import { expect, it } from "vitest";

import { session } from "./twin-session.js";

// Clockify answers 400 to a plain date in these three reads (live-time-off.json row 93, live-holidays.json row 65, live-more-time-forms.json rows 343 and 350).

const june = { start: "2026-06-01", end: "2026-06-30" };

/** A twin of an account in New York that also keeps the bounds each read was sent with. */
async function newYork() {
    const run = await session({ timeZone: "America/New_York" }), answer = run.twin.fetch;
    const bounds: unknown[] = [];
    Object.assign(run.twin, { fetch: async (request: Request) => {
        const url = new URL(request.url);
        if (/in-period|entities/.test(url.pathname)) bounds.push(Object.fromEntries(["start", "end"].flatMap((name) => url.searchParams.has(name) ? [[name, url.searchParams.get(name)]] : [])));
        return answer(request);
    } });
    return { ...run, bounds };
}

it("clockify_time_off_requests_list takes days, and the last one counts", async () => {
    const { twin, client, workspaceId, call, sent } = await newYork();
    const policyId = String(twin.state.policies[0]?.id);
    const { id } = await client.timeOff.submit({ workspaceId, policyId, timeOffPeriod: { isHalfDay: false, period: { start: "2026-06-30", days: 1 } } });
    const list = await call("clockify_time_off_requests_list", { ...june, statuses: ["ALL"] });
    expect(list.isError, list.text).toBe(false);
    expect(list.data).toMatchObject([{ id }]);
    expect(sent.at(-1)?.body).toMatchObject({ start: "2026-06-01T04:00:00Z", end: "2026-07-01T03:59:59Z" });
});

it("clockify_time_off_requests_list asks for end before it sends start alone", async () => {
    const { call, sent } = await newYork();
    const refused = await call("clockify_time_off_requests_list", { start: "2026-06-01" });
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/invalid_request.*start needs end/);
    expect(sent).toEqual([]);
});

it("clockify_holidays_list_in_period takes days, and the last one counts", async () => {
    const { client, workspaceId, call, bounds } = await newYork();
    const holiday = async (day: string) => (await client.holidays.create({ workspaceId, name: `Day ${day}`, datePeriod: { startDate: day, endDate: day }, everyoneIncludingNew: true })).id;
    const last = await holiday("2026-06-30");
    await holiday("2026-07-01");
    const list = await call("clockify_holidays_list_in_period", { userId: "me", ...june });
    expect(list.isError, list.text).toBe(false);
    expect(list.data).toMatchObject([{ id: last }]);
    expect(bounds).toEqual([{ start: "2026-06-01T04:00:00Z", end: "2026-07-01T03:59:59Z" }]);
});

it("clockify_entity_changes_list takes days, one bound alone too", async () => {
    const { call, bounds } = await newYork();
    await call("clockify_entity_changes_list", { changeType: "created", types: ["TAGS"], ...june });
    await call("clockify_entity_changes_list", { changeType: "created", types: ["TAGS"], end: june.end });
    expect(bounds).toEqual([{ start: "2026-06-01T04:00:00Z", end: "2026-07-01T03:59:59Z" }, { end: "2026-07-01T03:59:59Z" }]);
});

it("a time with a zone goes to Clockify as it is", async () => {
    const { call, sent, bounds } = await newYork();
    const times = { start: "2026-06-01T09:00:00+02:00", end: "2026-06-30T17:00:00Z" };
    await call("clockify_time_off_requests_list", times);
    await call("clockify_holidays_list_in_period", { userId: "me", ...times });
    await call("clockify_entity_changes_list", { changeType: "created", types: ["TAGS"], ...times });
    expect(sent.at(-1)?.body).toMatchObject(times);
    expect(bounds).toEqual([times, times]);
});

it("a day is not sent when the time zone of the account is not known", async () => {
    const run = await newYork(), answer = run.twin.fetch;
    Object.assign(run.twin, { fetch: async (request: Request) => {
        const response = await answer(request);
        return new URL(request.url).pathname.endsWith("/user") ? Response.json({ ...await response.json() as object, settings: {} }) : response;
    } });
    const refused = await run.call("clockify_time_off_requests_list", june);
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/start: the account's time zone could not be read/);
    expect(run.sent).toEqual([]);
});

it.each([
    ["clockify_time_off_requests_list", "start", { start: "2026-02-30", end: "2026-03-31" }],
    ["clockify_holidays_list_in_period", "end", { userId: "me", start: "2026-02-01", end: "2026-02-30" }],
    ["clockify_entity_changes_list", "end", { changeType: "created", types: ["TAGS"], end: "2026-02-30" }],
    ["clockify_users_set_member_rate", "since", { userId: "me", rateKind: "HOURLY", amount: 75, since: "2026-02-30", dry_run: true }],
])("%s says that a day of %s does not exist", async (tool, field, args) => {
    const { call, sent, bounds } = await newYork();
    const refused = await call(tool, args);
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain('"code":"invalid_request"');
    expect(refused.text).toMatch(new RegExp(`invalid ${field} .*2026-02-30 is not in the calendar`));
    expect([sent, bounds]).toEqual([[], []]);
});
