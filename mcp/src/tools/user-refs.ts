import { entityId } from "@apet97/clockify115-sdk/operation-receipt";
import { resolveGroupRefs, resolveUserRefs } from "@apet97/clockify115-sdk/resolve";
import type { CallToolResult } from "@modelcontextprotocol/server";

import type { Context } from "../client.js";

import { collectPagedList } from "./paging.js";
import { clarifyResult } from "./resolve-clarify.js";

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
        const rows = await collectPagedList<{ id?: string; name?: string; email?: string }>(
            (page) =>
                ctx.client.users.list({
                    workspaceId: ctx.workspaceId,
                    page,
                    "page-size": 200,
                    "include-roles": false,
                }),
            { pageSize: 200, requireComplete: true },
        );
        return rows.flatMap((r) => {
            if (!r.id?.trim()) return [];
            const user = { id: r.id, name: r.name ?? "" };
            const email = (r.email ?? "").trim();
            return [email ? { ...user, email } : user];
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
    return collectPagedList<{ id?: string; name?: string }>(
        (page) =>
            ctx.client.userGroups.list({
                workspaceId: ctx.workspaceId,
                page,
                "page-size": 200,
            }),
        { pageSize: 200, requireComplete: true },
    ).then((rows) => rows.flatMap((r) => (r.id?.trim() ? [{ id: r.id, name: r.name ?? "" }] : [])));
}

interface Assignees {
    userIds?: string[] | undefined;
    userGroupIds?: string[] | undefined;
}

export async function resolveAssignees(
    ctx: Context,
    action: string,
    verb: string,
    { userIds, userGroupIds }: Assignees,
): Promise<(Assignees & { ok: true }) | { ok: false; result: CallToolResult }> {
    const { listUsers, meUserId } = userRefHelpers(ctx);
    if (userIds?.length) {
        const r = await resolveUserRefs(userIds, {
            verb,
            meUserId: await meUserId(userIds),
            listUsers,
            verifyIds: true,
        });
        if (!r.ok) return { ok: false, result: clarifyResult(action, "userIds", "user", r.clarify) };
        userIds = r.userIds;
    }
    if (userGroupIds?.length) {
        const r = await resolveGroupRefs(userGroupIds, { verb, listGroups: () => listGroupRefs(ctx) });
        if (!r.ok) {
            return { ok: false, result: clarifyResult(action, "userGroupIds", "group", r.clarify) };
        }
        userGroupIds = r.groupIds;
    }
    return { ok: true, userIds, userGroupIds };
}
