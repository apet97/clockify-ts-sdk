import { pageMetadata } from "./internal/response-page.js";
import type { UserDtoV1 } from "./src/api/types/UserDtoV1.js";
import type { ClockifyApiClient } from "./src/index.js";

export interface HealthCheckResult {
    ok: boolean;
    userState?: "identified" | "unavailable";
    user?: UserDtoV1;
    latencyMs: number;
    serverTime?: Date;
    error?: unknown;
}

export async function clockifyHealth(client: ClockifyApiClient): Promise<HealthCheckResult> {
    const start = Date.now();
    try {
        const { data, rawResponse } = await client.users.getCurrentUser().withRawResponse();
        const latencyMs = Date.now() - start;
        const dateHeader = rawResponse.headers.get("date");
        const { partial, lastPageHeader } = pageMetadata(rawResponse);
        const user = partial || lastPageHeader === false ? undefined : data;
        const result: HealthCheckResult = {
            ok: true,
            userState: userStateOf(user),
            ...(user !== undefined && { user }),
            latencyMs,
        };
        if (dateHeader != null) {
            const parsed = Date.parse(dateHeader);
            if (Number.isFinite(parsed)) {
                result.serverTime = new Date(parsed);
            }
        }
        return result;
    } catch (error) {
        return {
            ok: false,
            userState: "unavailable",
            latencyMs: Date.now() - start,
            error,
        };
    }
}

function userStateOf(user: { id?: unknown } | null | undefined): "identified" | "unavailable" {
    return typeof user?.id === "string" && user.id.trim() !== "" ? "identified" : "unavailable";
}
