import { createClockifyClient, isClockifyApiError, verifyClockifyWebhook } from "clockify-sdk-ts-115";
import { describe, expect, it } from "vitest";

describe("clockify-sdk-ts-115 on Cloudflare Workers (nodejs_compat)", () => {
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
    // X-Request-Id proves node:crypto randomUUID works under nodejs_compat.
    expect(seen.headers.get("x-request-id")).toBeTruthy();
    // User-Agent proves node:os platform/arch works under nodejs_compat.
    expect(seen.headers.get("user-agent")).toContain("clockify-sdk-ts-115");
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
    const headers = new Headers({ "Clockify-Signature-Token": "expected-token" });
    expect(verifyClockifyWebhook({ headers, expectedToken: "expected-token" })).toBe(true);
    expect(verifyClockifyWebhook({ headers, expectedToken: "expected-tokeX" })).toBe(false);
    // Different lengths must be a clean false, not a timingSafeEqual RangeError.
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
