import { iterAll, mapPage } from "./iter.js";
import type { ClockifyRequestOptions } from "./request-options.js";
import type { ClockifyApi } from "./requests.js";
import type { ClockifyApiClient } from "./src/index.js";

type Client<Resource extends keyof ClockifyApiClient> = Pick<ClockifyApiClient, Resource>;

export interface LookupOptions extends ClockifyRequestOptions {
    maxPages?: number;
}

const PAGE_SIZE = 200;
const MAX_PAGES = 1000;

async function findById<Item extends { id?: string }>(
    id: string,
    list: (page: number, options: ClockifyRequestOptions) => PromiseLike<readonly Item[]>,
    { maxPages = MAX_PAGES, ...options }: LookupOptions = {},
): Promise<Item | undefined> {
    const items = iterAll(({ page }: { page: number }) => list(page, options), {}, {
        pageSize: PAGE_SIZE,
        maxPages,
        onTruncated() {
            throw new Error(`Lookup of ${id} stopped after ${maxPages} pages; the result is unknown.`);
        },
    });
    for await (const item of items) if (item.id === id) return item;
    return undefined;
}

export function findHoliday(
    client: Client<"holidays">,
    { workspaceId, holidayId }: { workspaceId: string; holidayId: string },
    options?: LookupOptions,
): Promise<ClockifyApi.HolidayDto | undefined> {
    return findById(
        holidayId,
        (page, request) => client.holidays.list({ workspaceId, page, "page-size": PAGE_SIZE }, request),
        options,
    );
}

export function findCustomField(
    client: Client<"customFields">,
    { workspaceId, customFieldId }: { workspaceId: string; customFieldId: string },
    options?: LookupOptions,
): Promise<ClockifyApi.CustomField | undefined> {
    return findById(
        customFieldId,
        (page, request) =>
            client.customFields.listForWorkspace({ workspaceId, page, "page-size": PAGE_SIZE }, request),
        options,
    );
}

export function findUserGroup(
    client: Client<"userGroups">,
    { workspaceId, userGroupId }: { workspaceId: string; userGroupId: string },
    options?: LookupOptions,
): Promise<ClockifyApi.UserGroupDtoV1 | undefined> {
    return findById(
        userGroupId,
        (page, request) => client.userGroups.list({ workspaceId, page, "page-size": PAGE_SIZE }, request),
        options,
    );
}

export function findExpenseCategory(
    client: Client<"expenseCategories">,
    { workspaceId, categoryId }: { workspaceId: string; categoryId: string },
    options?: LookupOptions,
): Promise<ClockifyApi.ExpenseCategoryDtoV1 | undefined> {
    return findById(
        categoryId,
        (page, request) =>
            mapPage(
                client.expenseCategories.list({ workspaceId, page, "page-size": PAGE_SIZE }, request),
                expenseCategoriesOf,
            ),
        options,
    );
}

export function findTimeOffRequest(
    client: Client<"timeOff">,
    { workspaceId, requestId }: { workspaceId: string; requestId: string },
    options?: LookupOptions,
): Promise<ClockifyApi.TimeOffRequestFullV1Dto | undefined> {
    return findById(
        requestId,
        (page, request) =>
            mapPage(
                client.timeOff.list({ workspaceId, page, pageSize: PAGE_SIZE, statuses: ["ALL"] }, request),
                ({ requests }) => requests ?? [],
            ),
        options,
    );
}

export async function listGroupMembers(
    client: Client<"users">,
    { workspaceId, userGroupId }: { workspaceId: string; userGroupId: string },
    { maxPages = MAX_PAGES, ...options }: LookupOptions = {},
): Promise<ClockifyApi.UserDtoV1[]> {
    const members: ClockifyApi.UserDtoV1[] = [];
    const pages = iterAll(
        ({ page, "page-size": pageSize }: { page: number; "page-size": number }) =>
            client.users.filterWorkspaceUsers({ workspaceId, userGroups: [userGroupId], page, pageSize }, options),
        {},
        {
            pageSize: PAGE_SIZE,
            maxPages,
            onTruncated() {
                throw new Error(`Group ${userGroupId} has more members than ${maxPages} pages hold.`);
            },
        },
    );
    for await (const member of pages) members.push(member);
    return members;
}

export function expenseCategoriesOf(
    response: ClockifyApi.ExpenseCategoriesDtoV1 | readonly ClockifyApi.ExpenseCategoryDtoV1[],
): readonly ClockifyApi.ExpenseCategoryDtoV1[] {
    return itemsOf(response, "categories", "expense categories");
}

export function webhooksOf(
    response: ClockifyApi.WebhookCollectionDtoV1 | readonly ClockifyApi.WebhookDtoV1[],
): readonly ClockifyApi.WebhookDtoV1[] {
    return itemsOf(response, "webhooks", "webhooks", []);
}

function itemsOf<Item>(response: unknown, key: string, what: string, absent?: readonly Item[]): readonly Item[] {
    const items: unknown = Array.isArray(response)
        ? response
        : response !== null && typeof response === "object" && !(key in response)
          ? absent
          : (response as Record<string, unknown> | null | undefined)?.[key];
    if (!Array.isArray(items)) throw new TypeError(`The ${what} response is not a list.`);
    return items as Item[];
}
