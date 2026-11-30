/**
 * Shared workspace user-reference helpers for the domain tool modules.
 *
 * The holidays, users, scheduling, groups, and time-off tools each need two
 * tiny lookups when resolving a user name/"me" in an id slot:
 *   - `listUsers`  -> every workspace user as `{ id, name, email? }` (paged to
 *                     the `page-size: 200` ceiling, roles excluded), fed to the
 *                     `clockify-sdk-ts-115/resolve` helpers.
 *   - `meUserId`   -> the current user's id, only when a reference says "me", via
 *                     the context's single-flight `currentUserId` memo when
 *                     present, else a direct `getCurrentUser()`.
 *
 * An explicit id or name must not depend on a self lookup, which can be refused
 * or name nobody, so `meUserId` takes the references it is resolved for.
 */
import { entityId } from "clockify-sdk-ts-115/operation-receipt";

import type { Context } from "../client.js";

import { collectPagedList } from "./paging.js";

/** GET /user answered without naming a user. */
export class UnresolvedCurrentUserError extends Error {}

export function requireResolvedUserId(id: string | undefined): string {
    if (!id?.trim()) {
        throw new UnresolvedCurrentUserError("Could not determine current user ID from getCurrentUser response.");
    }
    return id;
}

interface UserRefHelpers {
    /** Every workspace user as `{ id, name, email? }` (`page-size: 200`, no roles). */
    listUsers: () => Promise<Array<{ id: string; name: string; email?: string }>>;
    /** The current user's id. Rejects when it cannot be determined. */
    selfUserId: () => Promise<string>;
    /** {@link selfUserId} when one of `refs` says "me", otherwise "" without a lookup. */
    meUserId: (refs: string | readonly string[]) => Promise<string>;
}

/** Build the shared `listUsers` / `meUserId` helpers over a tool {@link Context}. */
export function userRefHelpers(ctx: Context): UserRefHelpers {
    const listUsers = async (): Promise<
        Array<{ id: string; name: string; email?: string }>
    > => {
        const rows = await collectPagedList(
            (page) =>
                ctx.client.users.list({
                    workspaceId: ctx.workspaceId,
                    page,
                    "page-size": 200,
                    "include-roles": false,
                }) as PromiseLike<Array<{ id?: string; name?: string; email?: string }>>,
            { pageSize: 200 },
        );
        return rows.map((r) => {
            const user = { id: r.id ?? "", name: r.name ?? "" };
            const email = r.email ?? "".trim();
            return email ? { ...user, email } : user;
        });
    };
    const selfUserId = async (): Promise<string> =>
        // Lazy single-flight memo when the context provides one (fetched once per
        // server lifetime); fall back to a direct call for hand-built contexts.
        ctx.currentUserId
            ? await ctx.currentUserId()
            : requireResolvedUserId(entityId(await ctx.client.users.getCurrentUser()));
    const meUserId = async (refs: string | readonly string[]): Promise<string> =>
        [refs].flat().some((ref) => ref.trim().toLowerCase() === "me") ? await selfUserId() : "";
    return { listUsers, selfUserId, meUserId };
}

/**
 * Every workspace user group as `{ id, name }`, paginated like `listUsers`
 * (`page-size: 200`, all pages). The projects / holidays / time-off group-name
 * resolvers previously copy-pasted a single-page (`page: 1`) fetch, so a real
 * group past row 200 resolved as unknown and stopped the write with a false
 * "did you mean?" clarification — this shares the paged walk instead.
 */
export function listGroupRefs(ctx: Context): Promise<Array<{ id: string; name: string }>> {
    return collectPagedList(
        (page) =>
            ctx.client.userGroups.list({
                workspaceId: ctx.workspaceId,
                page,
                "page-size": 200,
            }) as PromiseLike<Array<{ id?: string; name?: string }>>,
        { pageSize: 200 },
    ).then((rows) => rows.map((r) => ({ id: r.id ?? "", name: r.name ?? "" })));
}
