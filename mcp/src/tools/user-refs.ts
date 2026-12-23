import { entityId } from "@apet97/clockify115-sdk/operation-receipt";
import { looksLikeClockifyId, resolveGroupRefs, resolveUserRef, resolveUserRefs } from "@apet97/clockify115-sdk/resolve";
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
            { pageSize: 200 },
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
        { pageSize: 200 },
    ).then((rows) => rows.flatMap((r) => (r.id?.trim() ? [{ id: r.id, name: r.name ?? "" }] : [])));
}

type SingleUser = { ok: true; userId: string } | { ok: false; result: CallToolResult };

/** Resolve one "me"-or-ID-or-name user reference, trusting no ID until the workspace listing confirms it. */
export async function resolveOneUser(ctx: Context, action: string, verb: string, ref: string): Promise<SingleUser> {
    const { listUsers, meUserId } = userRefHelpers(ctx);
    const user = await resolveUserRef({ id: ref }, { verb, meUserId: await meUserId(ref), listUsers, trustIds: false });
    if (!user.ok) return { ok: false, result: clarifyResult(action, "userId", "user", user.clarify) };
    return { ok: true, userId: user.userId };
}

/** Resolve one user reference through the plural entry point, which verifies the ID against the workspace. */
export async function verifyOneUser(ctx: Context, action: string, verb: string, ref: string): Promise<SingleUser> {
    const { listUsers, meUserId } = userRefHelpers(ctx);
    const users = await resolveUserRefs([ref], { verb, meUserId: await meUserId(ref), listUsers, verifyIds: true });
    if (!users.ok) return { ok: false, result: clarifyResult(action, "userId", "user", users.clarify) };
    return { ok: true, userId: users.userIds[0] ?? "" };
}

/** Resolve one ID-or-name reference to a user group. An ID costs no request. */
export async function resolveOneGroup(
    ctx: Context, action: string, verb: string, ref: string,
): Promise<{ ok: true; groupId: string } | { ok: false; result: CallToolResult }> {
    if (looksLikeClockifyId(ref)) return { ok: true, groupId: ref.trim() };
    const groups = await resolveGroupRefs([ref], { verb, listGroups: () => listGroupRefs(ctx) });
    if (!groups.ok) return { ok: false, result: clarifyResult(action, "groupId", "group", groups.clarify) };
    return { ok: true, groupId: groups.groupIds[0] ?? "" };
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
