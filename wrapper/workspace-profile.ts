import type { IdInput } from "./internal/domain-ids.js";
import { isRecord } from "./internal/is-record.js";
import { readCompleteRecord } from "./iter.js";
import type { ClockifyRequestOptions } from "./request-options.js";
import { type ClockifyApi, DAYS_OF_WEEK } from "./requests.js";
import type { ClockifyApiClient } from "./src/index.js";
import { readWorkspaceAccess, type WorkspaceAccess } from "./workspace-access.js";

type Unknown = { readonly kind: "unknown" };
type Fact<T> = Unknown | { readonly kind: "known"; readonly value: T };
type Setting<Source extends string, T = string> = { readonly value: T; readonly source: Source };
type Reported<Source extends string> = Unknown | (Setting<Source> & { readonly kind: "known" });

/** The current user's display preferences and the settings reported by one workspace. */
export interface WorkspaceProfile {
    readonly workspaceId: IdInput<"workspace">;
    readonly workspaceName: Fact<string>;
    /** An empty list gives no evidence about which features are available. */
    readonly features: Fact<readonly string[]>;
    readonly access: Fact<WorkspaceAccess>;
    readonly timeZone: string;
    readonly dateFormat: string;
    readonly timeFormat: string;
    readonly weekStart: Setting<"user" | "workspace" | "default", ClockifyApi.DayOfWeek>;
    readonly locale: Setting<"user" | "default">;
    /** A display default. Use the currency on each monetary amount. */
    readonly defaultCurrency: Reported<"default-currency" | "hourly-rate" | "cost-rate">;
    readonly currencyFormat: Setting<"workspace" | "default">;
    readonly numberFormat: Reported<"workspace">;
}

function hasText(value: unknown): value is string {
    return typeof value === "string" && value.trim().length > 0;
}

function weekStart(user: unknown, workspace: unknown): WorkspaceProfile["weekStart"] {
    const name = user || workspace || "MONDAY";
    const value = DAYS_OF_WEEK.find(day => day === name);
    if (!value) throw new TypeError("Clockify returned an invalid weekStart.");
    return { value, source: user ? "user" : workspace ? "workspace" : "default" };
}

function defaultCurrency({ currencies, hourlyRate, costRate }: ClockifyApi.Workspace): WorkspaceProfile["defaultCurrency"] {
    const available = Array.isArray(currencies) ? currencies : [];
    const candidates = [
        ["default-currency", available.find(item => isRecord(item) && item.isDefault === true)?.code],
        ["hourly-rate", hourlyRate?.currency],
        ["cost-rate", costRate?.currency],
    ] as const;
    const selected = candidates.find(([, value]) => value != null);
    if (!selected || !hasText(selected[1])) return { kind: "unknown" };
    return { kind: "known", value: selected[1], source: selected[0] };
}

/** Read both complete records. A missing identity or required user preference fails the read. */
export async function workspaceProfile(
    client: Pick<ClockifyApiClient, "users" | "workspaces">,
    workspaceId: IdInput<"workspace">,
    options?: ClockifyRequestOptions,
): Promise<WorkspaceProfile> {
    if (!hasText(workspaceId)) throw new TypeError("A workspace ID is required.");
    const [viewer, workspace] = await Promise.all([
        readCompleteRecord(client.users.getCurrentUser({ "include-memberships": false }, options)),
        readCompleteRecord(client.workspaces.get({ workspaceId }, options)),
    ]);
    if (!isRecord(viewer) || !hasText(viewer.id)) throw new TypeError("Clockify did not identify the current user.");
    if (!isRecord(workspace) || workspace.id !== workspaceId) {
        throw new TypeError("Clockify did not return the requested workspace.");
    }
    const user = viewer.settings;
    if (!user || !hasText(user.timeZone) || !hasText(user.dateFormat) || !hasText(user.timeFormat)) {
        throw new TypeError("The Clockify user profile must include timeZone, dateFormat and timeFormat.");
    }
    const { workspaceSettings: settings, name, features } = workspace;
    const access = readWorkspaceAccess(workspace);
    return {
        workspaceId,
        workspaceName: hasText(name) ? { kind: "known", value: name } : { kind: "unknown" },
        features: Array.isArray(features) && features.length && features.every(hasText)
            ? { kind: "known", value: features } : { kind: "unknown" },
        access: isRecord(settings) && access ? { kind: "known", value: access } : { kind: "unknown" },
        timeZone: user.timeZone,
        dateFormat: user.dateFormat,
        timeFormat: user.timeFormat,
        weekStart: weekStart(user.weekStart, settings?.weekStart),
        locale: hasText(user.lang)
            ? { value: user.lang.replace("_", "-"), source: "user" }
            : { value: "en", source: "default" },
        defaultCurrency: defaultCurrency(workspace),
        currencyFormat: hasText(settings?.currencyFormat)
            ? { value: settings.currencyFormat, source: "workspace" }
            : { value: "CURRENCY_SPACE_VALUE", source: "default" },
        numberFormat: hasText(settings?.numberFormat)
            ? { kind: "known", value: settings.numberFormat, source: "workspace" }
            : { kind: "unknown" },
    };
}
