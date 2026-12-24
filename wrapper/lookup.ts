import { paging } from "./generated/behavior-policy.js";
import { iterAll, mapPage, RepeatedPageError, type IterOptions } from "./iter.js";
import type { ClockifyRequestOptions } from "./request-options.js";
import type { ClockifyApi } from "./requests.js";
import type { ClockifyApiClient } from "./src/index.js";

type Client<Resource extends keyof ClockifyApiClient> = Pick<ClockifyApiClient, Resource>;

export interface LookupOptions extends ClockifyRequestOptions {
    maxPages?: number;
}

const PAGE_SIZE = paging.lookupSize;
const MAX_PAGES = paging.lookupPages;

function everyPage<Item>(
    list: (page: number, options: ClockifyRequestOptions) => PromiseLike<readonly Item[]>,
    { maxPages = MAX_PAGES, ...options }: LookupOptions,
    truncated: (maxPages: number) => string,
    onPartialPage: NonNullable<IterOptions["onPartialPage"]>,
): AsyncGenerator<Item, void, void> {
    return iterAll(({ page }: { page: number }) => list(page, options), {}, {
        pageSize: PAGE_SIZE,
        maxPages,
        onPartialPage,
        onTruncated() {
            throw new Error(truncated(maxPages));
        },
    });
}

async function findById<Item extends { id?: string }>(
    id: string,
    list: (page: number, options: ClockifyRequestOptions) => PromiseLike<readonly Item[]>,
    options: LookupOptions = {},
    whole = false,
): Promise<Item | undefined> {
    let partial: number | undefined;
    const items = everyPage(list, options, (pages) => `Lookup of ${id} stopped after ${pages} pages; the result is unknown.`,
        (info) => { if (!whole || info.partial || info.count <= PAGE_SIZE) partial ??= info.page; });
    for await (const item of items) if (item.id === id) return item;
    if (partial !== undefined) throw new Error(`Lookup of ${id} read an incomplete page ${partial}; the result is unknown.`);
    return undefined;
}

/**
 * Clockify sends these lists whole and without Last-Page, whatever page and page-size say (live-holidays.json rows 46 and
 * 47). So a page can hold more rows than were asked for, and a second page repeats the first one.
 */
async function findInWholeList<Item extends { id?: string }>(
    id: string,
    list: (page: number, options: ClockifyRequestOptions) => PromiseLike<readonly Item[]>,
    options?: LookupOptions,
): Promise<Item | undefined> {
    try {
        return await findById(id, list, options, true);
    } catch (error) {
        if (error instanceof RepeatedPageError) return undefined;
        throw error;
    }
}

export function findHoliday(
    client: Client<"holidays">,
    { workspaceId, holidayId }: { workspaceId: string; holidayId: string },
    options?: LookupOptions,
): Promise<ClockifyApi.HolidayDto | undefined> {
    return findInWholeList(
        holidayId,
        (page, request) => client.holidays.list({ workspaceId, page, "page-size": PAGE_SIZE }, request),
        options,
    );
}

/**
 * A custom field of time entries or of users. Clockify's list without `entity-type` has only the fields of time entries, so
 * a field that is not there is looked up among those of users. A hidden field of users is in neither list
 * (directory-custom-field-use.json rows 6, 7 and 19), and is not found.
 */
export async function findCustomField(
    client: Client<"customFields">,
    { workspaceId, customFieldId }: { workspaceId: string; customFieldId: string },
    options?: LookupOptions,
): Promise<ClockifyApi.CustomField | undefined> {
    const find = (filter: { "entity-type"?: ["USER"] }) =>
        findInWholeList(
            customFieldId,
            (page, request) =>
                client.customFields.listForWorkspace({ workspaceId, page, "page-size": PAGE_SIZE, ...filter }, request),
            options,
        );
    return (await find({})) ?? find({ "entity-type": ["USER"] });
}

/**
 * A custom field's default value and status on one project: the field's `projectDefaultValues` entry for the project,
 * read from the workspace custom-field list. Undefined when the field is not found or has no entry for the project.
 */
export async function findProjectCustomField(
    client: Client<"customFields">,
    { workspaceId, projectId, customFieldId }: { workspaceId: string; projectId: string; customFieldId: string },
    options?: LookupOptions,
): Promise<ClockifyApi.CustomFieldDefaultValue | undefined> {
    const field = await findCustomField(client, { workspaceId, customFieldId }, options);
    return field?.projectDefaultValues?.find((entry) => entry.projectId === projectId);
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
                (response) =>
                    itemsOf<ClockifyApi.TimeOffRequestFullV1Dto>(
                        response,
                        "requests",
                        "time-off requests",
                        response.count === 0 ? [] : undefined,
                    ),
            ),
        options,
    );
}

export async function listGroupMembers(
    client: Client<"users">,
    { workspaceId, userGroupId }: { workspaceId: string; userGroupId: string },
    options: LookupOptions = {},
): Promise<ClockifyApi.UserDtoV1[]> {
    const members: ClockifyApi.UserDtoV1[] = [];
    const pages = everyPage(
        (page, request) =>
            client.users.filterWorkspaceUsers(
                { workspaceId, userGroups: [userGroupId], page, pageSize: PAGE_SIZE },
                request,
            ),
        options,
        (pages) => `Group ${userGroupId} has more members than ${pages} pages hold.`,
        ({ page }) => { throw new Error(`Page ${page} of the members of group ${userGroupId} is incomplete.`); },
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

/** A shared report by ID: Clockify has no read by ID, so the list is searched (sharedReportsFilter ALL_ADMIN). */
export function findSharedReport(
    client: Client<"sharedReports">,
    { workspaceId, sharedReportId }: { workspaceId: string; sharedReportId: string },
    options?: LookupOptions,
): Promise<ClockifyApi.SharedReportListItem | undefined> {
    return findInWholeList(
        sharedReportId,
        async (page, request) =>
            (await client.sharedReports.list({ workspaceId, page, pageSize: PAGE_SIZE, sharedReportsFilter: "ALL_ADMIN" }, request))
                .reports ?? [],
        options,
    );
}

/**
 * A scheduled assignment by ID. Clockify has no read by ID, so the assignments in the window from
 * `start` to `end` (yyyy-MM-ddThh:mm:ssZ) are searched; the window must include the assignment.
 */
export function findAssignment(
    client: Client<"scheduling">,
    { workspaceId, assignmentId, start, end }: { workspaceId: string; assignmentId: string; start: string; end: string },
    options?: LookupOptions,
): Promise<ClockifyApi.AssignmentListItem | undefined> {
    return findInWholeList(
        assignmentId,
        // Without this sort the pages can repeat one assignment and leave out another (live-assignments-order.json rows 39 to 42 and 66 to 73).
        (page, request) => client.scheduling.list({ workspaceId, start, end, "sort-column": "ID", page, "page-size": PAGE_SIZE }, request),
        options,
    );
}

