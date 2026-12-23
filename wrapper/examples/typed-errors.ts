import {
    ClockifyApiError,
    RateLimitError,
    classifyClockifyError,
    createClockifyClient,
    getRateLimitFromError,
    getRequestIdFromError,
    isClockifyApiError,
    isRateLimitError,
    promoteApiError,
} from "@apet97/clockify115-sdk";

const apiKey = process.env.CLOCKIFY_API_KEY;
const workspaceId = process.env.CLOCKIFY_WORKSPACE_ID;

if (!apiKey || !workspaceId) {
    console.error("Set CLOCKIFY_API_KEY and CLOCKIFY_WORKSPACE_ID to run this example.");
    process.exit(1);
}

const client = createClockifyClient({ apiKey });

try {
    await client.tags.get({ workspaceId, tagId: "deliberately-missing-tag-id" });
} catch (raw) {
    // Clockify answers 400, not 404, for a missing record. The code is not_found for both.
    if (classifyClockifyError(raw)?.code !== "not_found") throw raw;
    console.log(`(1) the tag does not exist — request ${getRequestIdFromError(raw)}`);
}

const fabricated = new ClockifyApiError({
    statusCode: 429,
    body: { message: "Too many requests" },
});

const promoted = promoteApiError(fabricated);
if (promoted instanceof RateLimitError) {
    console.log(
        `(2) promoted base ClockifyApiError(429) → RateLimitError. retryAfterMs=${
            promoted.retryAfterMs ?? "(no header)"
        }`,
    );
}

try {
    await client.tags.list({ workspaceId });
} catch (raw) {
    if (isRateLimitError(raw)) {
        const resetAt = getRateLimitFromError(raw)?.resetAt;
        const waitMs = resetAt != null ? Math.max(0, resetAt.getTime() - Date.now()) : 1000;
        console.log(`(3) hit rate limit — sleeping ${waitMs}ms before retry`);
    } else if (isClockifyApiError(raw)) {
        console.error(`(3) SDK error: status=${raw.statusCode}`, raw.body);
    } else {
        throw raw;
    }
}
