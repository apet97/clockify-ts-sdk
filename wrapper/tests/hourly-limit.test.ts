import { describe, expect, it, vi } from "vitest";

import { createClockifyEmulator } from "../../testkit/emulator.mjs";
import { createClockifyClient } from "../create-client.js";
import { classifyClockifyError, clockifyErrorDetail } from "../errors.js";
import { ClockifyApiError } from "../src/errors/index.js";
import { resendRefusedWrite, runWrite } from "../write-outcome.js";

const HOURLY = "You have reached limit of 30 requests per hour allowed on Free plan.";
// The body of app.clockify.me, 2026-11-18 (docs/api-behavior.md).
const TRIAL = {
    message: "Too many requests!", code: 429, rateLimitCode: null,
    customMessage: "You have reached limit of 20 requests per second allowed on Trial plan.",
};

async function exhausted() {
    const twin = createClockifyEmulator({ plan: "FREE" });
    const fetch = vi.fn(twin.fetch);
    const client = createClockifyClient({ apiKey: "offline", fetch, maxRetries: 0 });
    for (let sent = 0; sent < 30; sent++) await client.users.getCurrentUser();
    fetch.mockClear();
    const create = () => client.tags.create({ workspaceId: twin.workspaceId, name: "t" });
    return { client, create, fetch };
}

describe("the hourly limit of a Free workspace", () => {
    it("shows Clockify's own sentence about the limit", async () => {
        const { client } = await exhausted();
        const error: unknown = await client.users.getCurrentUser().catch((reason: unknown) => reason);

        expect(clockifyErrorDetail(error)).toBe(`Too many requests! ${HOURLY}`);
        expect(classifyClockifyError(error)?.code).toBe("rate_limited");
    });

    it("sends a refused create once, and the write stays refused", async () => {
        const { create, fetch } = await exhausted();

        expect(await runWrite(create, { random: () => 0 })).toMatchObject({
            status: "refused", reason: { kind: "rate-limited", sends: 1 }, statusCode: 429,
        });
        expect(fetch).toHaveBeenCalledTimes(1);
        await expect(resendRefusedWrite(create)).rejects.toMatchObject({ statusCode: 429 });
        expect(fetch).toHaveBeenCalledTimes(2);
    });
});

it("still sends a write again that the limit of a second refused", async () => {
    vi.useFakeTimers();
    try {
        const fetch = vi.fn(async () => fetch.mock.calls.length === 1 ? Response.json(TRIAL, { status: 429 }) : Response.json({ id: "t" }, { status: 201 }));
        const client = createClockifyClient({ apiKey: "k", fetch });
        const written = runWrite(() => client.tags.create({ workspaceId: "w", name: "t" }));
        await vi.runAllTimersAsync();

        expect(await written).toMatchObject({ status: "created" });
        expect(fetch).toHaveBeenCalledTimes(2);
    } finally {
        vi.useRealTimers();
    }
});

it("adds the second sentence only to Clockify's own refusal", () => {
    const detail = (body: unknown, statusCode = 429) => clockifyErrorDetail(new ClockifyApiError({ statusCode, body }));

    expect(detail(TRIAL)).toBe("Too many requests! You have reached limit of 20 requests per second allowed on Trial plan.");
    expect(detail({ message: "Too many requests" })).toBe("Too many requests");
    expect(detail({ ...TRIAL, customMessage: 7 })).toBe("Too many requests!");
    expect(detail({ message: "Name is too long", customMessage: "zz" }, 400)).toBe("Name is too long");
});
