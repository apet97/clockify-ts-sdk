import { isClockifyRateLimitBody } from "../src/core/request.js";

/** "You have reached limit of 20 requests per second allowed on Trial plan." of Clockify's own rate-limit refusal. */
export function rateLimitSentence(body: unknown): string | undefined {
    if (!isClockifyRateLimitBody(body)) return undefined;
    const { customMessage } = body as { customMessage?: unknown };
    return typeof customMessage === "string" ? customMessage.trim() : undefined;
}
