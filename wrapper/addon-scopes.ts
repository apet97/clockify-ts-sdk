import {
    ADDON_SCOPE_OPERATIONS,
    type AddonScopeName,
    type AddonScopeOperationName,
    type OperationPolicy,
} from "./addon-scopes-data.js";
import { assertNever } from "./internal/assert-never.js";
import type { ClockifyService } from "./internal/routing.js";

export { ADDON_SCOPE_OPERATIONS };
export type { AddonScopeName, AddonScopeOperationName, OperationPolicy };

/** The scope that an add-on token needs for one operation, and the source of that fact. */
export type AddonScope =
    | { readonly status: "documented"; readonly scope: AddonScopeName }
    | { readonly status: "recorded"; readonly scope: AddonScopeName; readonly cassette: string }
    | { readonly status: "unverified" }
    | { readonly status: "unreachable"; readonly reason: string };

/** One API operation. `service` names the host, and `path` is the template below the base URL of that host. */
export interface AddonScopeOperation {
    readonly operation: AddonScopeOperationName;
    readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    readonly path: string;
    readonly service: ClockifyService;
    readonly addonScope: AddonScope;
}

/** The scopes for a set of operations, and the operations for which no scope is known. */
export interface AddonScopeNeeds {
    readonly scopes: readonly AddonScopeName[];
    readonly unverified: readonly AddonScopeOperationName[];
    readonly unreachable: readonly AddonScopeOperationName[];
}

/** Lists the operations that need one of these scopes. The list does not include unverified or unreachable operations. */
export function operationsForScopes(scopes: readonly AddonScopeName[]): readonly AddonScopeOperation[] {
    if (!Array.isArray(scopes)) throw new TypeError("Provide an array of add-on scopes.");
    return ADDON_SCOPE_OPERATIONS.filter(
        ({ addonScope }) => "scope" in addonScope && scopes.includes(addonScope.scope),
    );
}

/** Names the scopes that a manifest must declare for these operations. Read `unverified` and `unreachable` too. */
export function scopesForOperations(names: readonly AddonScopeOperationName[]): AddonScopeNeeds {
    const scopes = new Set<AddonScopeName>();
    const unverified: AddonScopeOperationName[] = [];
    const unreachable: AddonScopeOperationName[] = [];
    for (const name of new Set(names)) {
        const row = ADDON_SCOPE_OPERATIONS.find(({ operation }) => operation === name);
        if (row === undefined) throw new TypeError(`There is no operation named ${JSON.stringify(name)}.`);
        const { addonScope } = row;
        switch (addonScope.status) {
            case "documented":
            case "recorded":
                scopes.add(addonScope.scope);
                break;
            case "unverified":
                unverified.push(name);
                break;
            case "unreachable":
                unreachable.push(name);
                break;
            default:
                assertNever(addonScope);
        }
    }
    return { scopes: [...scopes].sort(), unverified, unreachable };
}
