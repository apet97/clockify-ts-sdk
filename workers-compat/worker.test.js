import { createClockifyClient, isClockifyApiError, verifyClockifyWebhook } from "@apet97/clockify115-sdk";
import { durationSeconds, majorToMinor, parseDuration, parseMajorUnits, roundDuration } from "@apet97/clockify115-sdk/domain";
import { reportQuery } from "@apet97/clockify115-sdk/report-query";
import { createSync } from "@apet97/clockify115-sdk/sync";
import { describe, expect, it } from "vitest";

describe("@apet97/clockify115-sdk on Cloudflare Workers (nodejs_compat)", () => {
  it("constructs a client and sends the expected request in workerd", async () => {
    let seen;
    const client = createClockifyClient({
      apiKey: "workers-compat",
      fetch: (input, init) => {
        seen = new Request(input, init);
        return Promise.resolve(Response.json({ id: "u1" }));
      },
    });

    const user = await client.users.getCurrentUser();
    expect(user.id).toBe("u1");
    expect(new URL(seen.url).href).toBe("https://api.clockify.me/api/v1/user");
    expect(seen.headers.get("x-api-key")).toBe("workers-compat");
    expect(seen.headers.get("x-request-id")).toBeTruthy();
    expect(seen.headers.get("user-agent")).toContain("clockify115-sdk/");
  });

  it("streams reports with independent currency totals in workerd", async () => {
    const client = createClockifyClient({
      apiKey: "workers-compat",
      fetch: () => Promise.resolve(Response.json({
        totals: [{ entriesCount: 1, totalAmountByCurrency: [
          { currency: "USD", amount: 100 }, { currency: "EUR", amount: 200 },
        ] }],
        timeentries: [{ _id: "row" }],
      })),
    });
    const report = reportQuery(client.workspace("1".repeat(24)), {
      from: "2026-03-08", through: "2026-03-08", timeZone: "America/Los_Angeles",
    });
    const pages = report.pages();
    const first = await pages.next();
    expect(first.value.amounts.byCurrency.map((row) => row.currency)).toEqual(["USD", "EUR"]);
    expect((await pages.next()).done).toBe(true);
  });

  it("converts major amounts and rounds elapsed time in workerd", () => {
    expect(majorToMinor(parseMajorUnits("12.345"))).toBe(1235);
    expect(roundDuration(parseDuration("PT1H7M30S"), durationSeconds(900))).toBe(4500);
  });

  it("surfaces upstream errors as ClockifyApiError", async () => {
    const client = createClockifyClient({
      apiKey: "workers-compat",
      fetch: () => Promise.resolve(Response.json({ message: "Unauthorized" }, { status: 401 })),
    });
    const error = await client.users
      .getCurrentUser()
      .then(() => undefined)
      .catch((e) => e);
    expect(isClockifyApiError(error)).toBe(true);
    expect(error.statusCode).toBe(401);
  });

  it("verifies webhook signature tokens with node:crypto timingSafeEqual", () => {
    const headers = new Headers({ "Clockify-Signature": "expected-token" });
    expect(verifyClockifyWebhook({ headers, expectedToken: "expected-token" })).toBe(true);
    expect(verifyClockifyWebhook({ headers, expectedToken: "expected-tokeX" })).toBe(false);
    expect(verifyClockifyWebhook({ headers, expectedToken: "short" })).toBe(false);
  });

  it("retries a rate-limited GET through the composed retry policy", async () => {
    let calls = 0;
    const client = createClockifyClient({
      apiKey: "workers-compat",
      retryPolicy: { maxRetries: 1 },
      fetch: () => {
        calls++;
        return Promise.resolve(
          calls === 1
            ? new Response("slow down", { status: 429, headers: { "Retry-After": "0" } })
            : Response.json({ id: "u1" }),
        );
      },
    });
    const user = await client.users.getCurrentUser();
    expect(user.id).toBe("u1");
    expect(calls).toBe(2);
  });

  it("propagates the caller's abort reason in workerd", async () => {
    const controller = new AbortController();
    const reason = new Error("caller stopped");
    const client = createClockifyClient({
      apiKey: "workers-compat",
      fetch: (input, init) =>
        new Promise((_resolve, reject) => {
          const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
          signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
          controller.abort(reason);
        }),
    });
    const error = await client.users
      .getCurrentUser({}, { abortSignal: controller.signal })
      .then(() => undefined)
      .catch((e) => e);
    expect(error).toBe(reason);
  });

  it("refuses a dot-segment path parameter before dispatch", async () => {
    let dispatched = false;
    const client = createClockifyClient({
      apiKey: "workers-compat",
      fetch: () => {
        dispatched = true;
        return Promise.resolve(Response.json({}));
      },
    });
    const error = await client.tags
      .delete({ workspaceId: "000000000000000000000001", tagId: ".." })
      .then(() => undefined)
      .catch((e) => e);
    expect(error).toBeInstanceOf(TypeError);
    expect(dispatched).toBe(false);
  });
});

it("reviews a JSON plan in workerd and skips a journaled create", async () => {
  const id = "000000000000000000000001";
  let creates = 0;
  const client = createClockifyClient({
    apiKey: "workers-compat",
    fetch: (input, init) => {
      const request = new Request(input, init);
      if (request.method === "GET") {
        // The plan reads back existing tags before it proposes a create: the list is empty here.
        const isWorkspace = new URL(request.url).pathname.endsWith("/" + id);
        return Promise.resolve(Response.json(isWorkspace ? { id, workspaceSettings: {} } : []));
      }
      creates++;
      return Promise.resolve(Response.json({ workspaceId: id, id: "000000000000000000000002" }, { status: 201 }));
    },
  });
  const ws = client.workspace(id);
  const plan = await ws.plan([{ key: "row-1", action: "tags.create", body: { name: "Night" } }]);
  expect(creates).toBe(0);
  expect((await ws.apply(plan, { budget: 1 })).applied).toBe(1);
  expect((await ws.apply(JSON.parse(JSON.stringify(plan)), { budget: 1 })).skipped).toBe(1);
  expect(creates).toBe(1);
});

it("synchronizes through an injected adapter without loading a database in workerd", async () => {
  const workspaceId = "000000000000000000000001";
  const tag = { workspaceId, id: "000000000000000000000002", name: "Worker", archived: false };
  const client = createClockifyClient({
    apiKey: "workers-compat",
    fetch: async (input, init) => {
      const url = new URL(new Request(input, init).url);
      if (url.pathname.endsWith("/" + workspaceId)) return Response.json({ id: workspaceId });
      return Response.json(url.pathname.endsWith("/tags") && url.searchParams.get("archived") === "false" ? [tag] : []);
    },
  });
  let current = { revision: 0, records: [] };
  const sync = createSync(client.workspace(workspaceId), {
    async load() { return current; },
    async commit(scope, revision, { upserts, removals }) {
      expect(scope).toBe(workspaceId);
      expect(removals).toEqual([]);
      expect(revision).toBe(0);
      current = { revision: 1, records: upserts };
      return true;
    },
  });
  expect(await sync.full()).toMatchObject({ revision: 1, total: 2 });
  expect((await sync.snapshot()).records).toContainEqual({ kind: "tags", id: tag.id, data: tag });
  expect(await sync.reconcile()).toMatchObject({ revision: 1, created: [], updated: [], removed: [] });
});
