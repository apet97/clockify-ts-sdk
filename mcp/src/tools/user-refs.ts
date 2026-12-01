import { entityId } from "clockify-sdk-ts-115/operation-receipt";

import type { Context } from "../client.js";

import { collectPagedList } from "./paging.js";

export class UnresolvedCurrentUserError extends Error {}

export function requireResolvedUserId(id: string | undefined): string {
    if (!id?.trim()) {
        throw new UnresolvedCurrentUserError("Could not determine current user ID from getCurrentUser response.");
    }
    return id;
}

interface UserRefHelpers {
    listUsers: () => Promise<Array<{ id: string; name: string; email?: string }>>;
    selfUserId: () => Promise<string>;
    meUserId: (refs: string | readonly string[]) => Promise<string>;
}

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
        ctx.currentUserId
            ? await ctx.currentUserId()
            : requireResolvedUserId(entityId(await ctx.client.users.getCurrentUser()));
    const meUserId = async (refs: string | readonly string[]): Promise<string> =>
        [refs].flat().some((ref) => ref.trim().toLowerCase() === "me") ? await selfUserId() : "";
    return { listUsers, selfUserId, meUserId };
}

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
