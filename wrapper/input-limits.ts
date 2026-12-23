/**
 * Clockify's measured input limits for the writes add-ons use most, with the exact refusal Clockify sends.
 *
 * Measured live on the developer workspace with an owner API key (spec/evidence/recordings/input-limits.json and
 * input-limits-more.json, for user groups directory-user-groups.json, for the number of visible custom fields
 * directory-custom-field-limit.json; the behaviour model's `<operation>.input-<case>` claims cite the rows). The SDK checks these
 * before sending (`operationInputProblems`, `callOperation`), and the testkit twin answers them as Clockify does.
 *
 * An empty or a blank text breaks two rules at once: there is no value, and it is too short. For the name of a project or a custom
 * field and for the number and the currency of a new invoice, Clockify names either rule when the same request is repeated
 * (live-empty-names.json, input-limits-repeats.json rows 3 and 6). The rules here name one of the two, so Clockify's message can differ.
 *
 * A limit is here for a route only when a recording of that route or Clockify's document of it states it. A create and
 * its update can differ: Clockify refuses a new holiday that ends before it starts, and stores such an update
 * (live-holidays.json rows 27 and 91). What only the other route shows goes to Clockify.
 *
 * What is not a rule here because Clockify accepts it: padded names (stored trimmed), a padded time-entry description
 * (stored as sent), zero-length and over-24-hour entries, entries across midnight, overlapping or in the future,
 * parts of a second (dropped, but an update keeps those of its start and a bulk edit those of both times) and UTC offsets (stored in UTC), negative and fractional expense amounts
 * (stored in cents, half up), a payment larger than the balance, duplicate invoice numbers, and a name that differs
 * from an existing one only in case. Rates and money amounts in cents are whole numbers: a fraction is cut
 * (12.345 is stored as 12).
 */

/** One measured refusal: the HTTP status, Clockify's code and message. */
export interface InputLimitRefusal {
    readonly status: number;
    readonly code: number;
    readonly message: string;
    /** Where in the request the refused value sits, for example `body.name`. */
    readonly at: string;
}

type Rule =
    | { readonly kind: "length"; readonly at: string; readonly min?: number; readonly max?: number; readonly trim?: true; readonly message: string }
    | { readonly kind: "forbid"; readonly at: string; readonly pattern: RegExp; readonly message: string; readonly code: number }
    | { readonly kind: "match"; readonly at: string; readonly pattern: RegExp; readonly message: string }
    | { readonly kind: "number"; readonly at: string; readonly min?: number; readonly max?: number; readonly message: string }
    | { readonly kind: "int32"; readonly at: string }
    | { readonly kind: "items"; readonly at: string; readonly min?: number; readonly max?: number; readonly message: string }
    | { readonly kind: "dateTime"; readonly at: string; readonly message: (field: string) => string }
    | { readonly kind: "order"; readonly from: string; readonly to: string; readonly maxHours?: number }
    | { readonly kind: "negativeDuration"; readonly at: string };

/** A full date-time with seconds and a zone; Clockify refuses a date, a missing zone or missing seconds. */
const DATE_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/;
const COLOR = /^#[0-9a-fA-F]{6}$/;
const ESTIMATE_RANGE = "Estimate must be greater than 0h and less than 2,562,047,788,015,215h";
const POSITIVE = "Amount has to be a positive value.";
const dateField = (nullable: boolean) => (field: string) =>
    `You entered invalid value for field : [${field}]. Values that represent [${field}] ${nullable ? "can" : "can't"} be null and can't be ` +
    `empty. Please make sure that the [${field}] date is not greater than 9999-12-31 and not less than 0001-01-01. Ensure that the ` +
    `[${field}] date is in following format: "yyyy-MM-ddThh:mm:ssZ" Example: 2018-11-29T13:00:46Z.`;

const name = (min: number, max: number, message: string, trim = true): Rule =>
    ({ kind: "length", at: "name", min, max, ...(trim && { trim: true as const }), message });
/** A text that is neither empty nor blank. */
const required = (message: string, at = "name"): Rule => ({ kind: "length", at, min: 1, trim: true, message });
const tagName: readonly Rule[] = [
    required("Tag name is required"),
    { kind: "length", at: "name", max: 100, trim: true, message: "Tag name cannot be longer than 100." },
];
const groupName: readonly Rule[] = [
    required("User group name is required"),
    { kind: "length", at: "name", max: 100, trim: true, message: "User group name cannot be longer than 100" },
];
const client = (update: boolean): readonly Rule[] => [
    required("Client name is required"),
    { kind: "length", at: "name", max: 100, trim: true, message: "Client name cannot be longer than 100." },
    { kind: "length", at: "note", max: 3000, message: "Client note cannot be longer than 3000." },
    { kind: "length", at: "address", max: 3000, message: "Client address cannot be longer than 3000." },
    // An empty address has a refusal of its own (live-empty-texts.json rows client.create.email.empty and client.update.email.empty).
    { kind: "forbid", at: "email", pattern: /^$/, message: "Provided email address is not valid", code: 1045 },
    { kind: "match", at: "email", pattern: /^[^\s@]+@[^\s@]+\.[^\s@]+$/, message: "Please enter valid value for email" },
    ...(update ? [{ kind: "items", at: "ccEmails", max: 3, message: "Number of additional emails must be less than 3" } as const] : []),
];
const rate = (at: string): readonly Rule[] => [{ kind: "number", at, min: 0, message: POSITIVE }, { kind: "int32", at }];
/** The date of a rate. A date in the future gets the same text, and only Clockify's clock tells it. */
const rateDate = (at: string): Rule => ({ kind: "dateTime", at,
    message: (field) => dateField(true)(field).replace("can't be empty.", "can't be empty and can't be in future.") });
const projectName: readonly Rule[] = [
    required("Project name is required"), name(2, 250, "Project name has to be between 2 and 250 characters long"),
];
const project: readonly Rule[] = [
    ...projectName,
    { kind: "length", at: "note", max: 16384, message: "Note cannot contain more than 16384 characters." },
    { kind: "match", at: "color", pattern: COLOR, message: "Color not valid" },
    ...rate("hourlyRate.amount"),
    ...rate("costRate.amount"),
    rateDate("hourlyRate.since"),
    rateDate("costRate.since"),
];
// Only a new entry can have no start. Each of the four writes can have no end (live-more-time-forms.json rows 13 to 63).
const entry = (description: string, startNullable: boolean, at = ""): readonly Rule[] => [
    { kind: "length", at: at + "description", max: 3000, message: description },
    { kind: "dateTime", at: at + "start", message: dateField(startNullable) },
    { kind: "dateTime", at: at + "end", message: dateField(true) },
    { kind: "order", from: at + "start", to: at + "end", maxHours: 999 },
];
const expense: readonly Rule[] = [
    { kind: "length", at: "notes", max: 3000, message: "Expense note cannot be longer than 3000 characters" },
    { kind: "dateTime", at: "date", message: dateField(false) },
];
const category: readonly Rule[] = [
    required("Category name is required"),
    { kind: "length", at: "name", max: 250, trim: true, message: "Category name cannot be longer than 250." },
];
const policy: readonly Rule[] = [
    required("Name is required"),
    name(2, 100, "Policy name must be between 2 and 100 characters long"),
    { kind: "match", at: "color", pattern: COLOR, message: "Color not valid" },
    { kind: "number", at: "negativeBalance.amount", min: 0, message: "Amount can't be less than 0" },
];
const holiday = (min: number, max: number, message: string): readonly Rule[] => [
    required("must not be blank"),
    name(min, max, message),
    { kind: "match", at: "color", pattern: COLOR, message: "Color not valid" },
];
const customFieldName: readonly Rule[] = [
    required("Name can't be empty"), name(2, 250, "Custom field name has to be between 2 and 250 characters long"),
];
const balance = (at: string): Rule => ({ kind: "number", at, max: 10000, message: "Value cannot be larger than 10000" });
const users: Rule = { kind: "items", at: "userIds", min: 1, message: "must not be empty" };

/** The measured rules per SDK operation name, checked in order; the first refused value is Clockify's answer. */
const RULES: Readonly<Record<string, readonly Rule[]>> = {
    "tags.create": tagName,
    "tags.update": tagName,
    "userGroups.create": groupName,
    "userGroups.update": groupName,
    "clients.create": client(false),
    "clients.update": client(true),
    "projects.create": project,
    "projects.update": project,
    "projects.createFromTemplate": projectName,
    "projects.updateEstimate": [
        { kind: "number", at: "budgetEstimate.estimate", min: 0, message: POSITIVE },
        { kind: "negativeDuration", at: "timeEstimate.estimate" },
    ],
    "projects.updateUserHourlyRate": [...rate("amount"), rateDate("since")],
    "projects.updateUserCostRate": [...rate("amount"), rateDate("since")],
    "projects.updateMemberships": [...rate("memberships[].hourlyRate.amount"), ...rate("memberships[].costRate.amount")],
    "tasks.create": [
        name(1, 1000, "Task name has to be between 1 and 1000 characters long"),
        { kind: "negativeDuration", at: "estimate" },
        { kind: "number", at: "budgetEstimate", min: 0, message: "Estimate has to be a positive value." },
    ],
    "tasks.update": [name(1, 1000, "Task name has to be between 1 and 1000 characters long")],
    "tasks.updateBillableRate": rate("amount"),
    "tasks.updateCostRate": rate("amount"),
    "timeEntries.create": entry("Description must be less than 3000 characters long", true),
    "timeEntries.createForUser": entry("Description must be less than 3000 characters long", true),
    "timeEntries.update": entry("size must be between 0 and 3000", false),
    "timeEntries.startTimer": entry("size must be between 0 and 3000", false, "[]."),
    "timeEntries.updateForUser": [{ kind: "dateTime", at: "end", message: dateField(false) }],
    "timeEntries.markInvoiced": [{ kind: "items", at: "timeEntryIds", min: 1, message: "At least one time entry must be provided." }],
    "timeEntries.getMultipleTimeEntries": [{ kind: "items", at: "timeEntryIds", min: 1, message: "At least one time entry must be provided." }],
    "customFields.createForWorkspace": customFieldName,
    "customFields.updateForWorkspace": customFieldName,
    "expenseCategories.create": category,
    "expenseCategories.update": category,
    "expenses.create": expense,
    "expenses.update": expense,
    "invoices.create": [
        { kind: "dateTime", at: "issuedDate", message: dateField(false) },
        { kind: "dateTime", at: "dueDate", message: dateField(false) },
        { kind: "length", at: "number", min: 1, max: 3000, message: "Invoice ID has to be between 1 and 3000 characters long" },
        required("Currency is required", "currency"),
        { kind: "length", at: "currency", max: 100, message: "Currency has to be between 1 and 100 characters long." },
        { kind: "order", from: "issuedDate", to: "dueDate" },
    ],
    "invoices.update": [
        { kind: "length", at: "number", min: 1, message: "Invoice number is required" },
        { kind: "length", at: "currency", min: 1, max: 100, message: "Currency has to be between 1 and 100 characters long." },
        { kind: "number", at: "taxPercent", min: -100, max: 100, message: "Tax must be a value between -100 and 100." },
        // money-invoices.json row update.discount-101. The lower bound is the one that Clockify's message names.
        { kind: "number", at: "discountPercent", min: -100, max: 100, message: "Discount must be a value between -100 and 100." },
        { kind: "number", at: "tax2Percent", min: -100, max: 100, message: "Tax must be a value between -100 and 100." },
    ],
    "invoicePayments.create": [
        { kind: "number", at: "amount", min: 1, message: "must be greater than or equal to 1" },
        { kind: "length", at: "note", max: 1000, message: "Note length should not exceed 1000 characters" },
    ],
    "holidays.create": [
        ...holiday(2, 100, "Holiday name must be between 2 and 100 characters long"),
        { kind: "order", from: "datePeriod.startDate", to: "datePeriod.endDate" },
    ],
    "holidays.update": holiday(2, 50, "length must be between 2 and 50"),
    "timeOffPolicies.create": policy,
    "timeOffPolicies.update": policy,
    "balances.update": [users, balance("value")],
    "balanceAssignment.createBalanceAssignment": [
        users,
        // Every amount above 0; 0 and -1 are refused (live-balances.json rows 112 and 113).
        { kind: "number", at: "balance", min: Number.MIN_VALUE, message: "Balance has to be a positive value" },
        balance("balance"),
    ],
    "balanceAssignment.updateBalanceAssignment": [balance("balanceChange")],
};

/**
 * The operations that refuse a name such as `a<b>`, with the code of the refusal (live-renamed-tags.json): "<", then at least
 * one character, then ">". Clockify takes a name with one of the two alone, `a<>b` and `a>b<c`.
 */
const BRACKETS: Readonly<Record<string, number>> = {
    "tags.create": 501, "tags.update": 501, "clients.create": 501, "clients.update": 501, "projects.create": 501, "projects.update": 501,
    "tasks.create": 501, "tasks.update": 400, "userGroups.create": 501, "userGroups.update": 501,
    "expenseCategories.create": 501, "expenseCategories.update": 501,
    "customFields.createForWorkspace": 501, "customFields.updateForWorkspace": 501,
    "holidays.create": 501, "holidays.update": 400, "timeOffPolicies.create": 501, "timeOffPolicies.update": 400,
};

function rulesOf(operationName: string): readonly Rule[] {
    const rules = RULES[operationName] ?? [], code = BRACKETS[operationName];
    if (code === undefined) return rules;
    return [...rules, { kind: "forbid", at: "name", pattern: /<[^>]+>/, message: "You entered wrong value. Don't use \"<\" and \">\" characters", code }];
}

/** The SDK operation names that carry measured input limits. */
export const INPUT_LIMIT_OPERATIONS: readonly string[] = Object.freeze([...new Set([...Object.keys(RULES), ...Object.keys(BRACKETS)])]);

const INT32_MAX = 2_147_483_647;

function valuesAt(body: unknown, path: string): { at: string; value: unknown }[] {
    let found: { at: string; value: unknown }[] = [{ at: "body", value: body }];
    for (const part of path.split(".")) {
        found = found.flatMap(({ at, value }) => {
            if (part === "[]") return Array.isArray(value) ? value.map((item: unknown, i) => ({ at: `${at}[${i}]`, value: item })) : [];
            if (part.endsWith("[]")) {
                const list = value !== null && typeof value === "object" ? (value as Record<string, unknown>)[part.slice(0, -2)] : undefined;
                return Array.isArray(list) ? list.map((item: unknown, i) => ({ at: `${at}.${part.slice(0, -2)}[${i}]`, value: item })) : [];
            }
            const next = value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>)[part] : undefined;
            return next === undefined || next === null ? [] : [{ at: `${at}.${part}`, value: next }];
        });
    }
    return found;
}

const number = (value: unknown): number | undefined =>
    typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value)) ? Number(value) : undefined;

/** Clockify prints the instant it compares as UTC whole seconds, or a plain date as sent. */
const shown = (value: string): string => (/^\d{4}-\d\d-\d\d$/.test(value) ? value : new Date(Date.parse(value)).toISOString().replace(/\.\d{3}Z$/, "Z"));

function refusalOf(rule: Rule, body: unknown): InputLimitRefusal | undefined {
    const refuse = (at: string, message: string, code = 501): InputLimitRefusal => ({ status: 400, code, message, at });
    if (rule.kind === "order") {
        const pairs = rule.from.startsWith("[].")
            ? valuesAt(body, "[]").map(({ at, value }) => [rule.from, rule.to].map((path) => {
                const found = valuesAt(value, path.slice(3))[0];
                return found && { at: at + found.at.slice("body".length), value: found.value };
            }))
            : [[valuesAt(body, rule.from)[0], valuesAt(body, rule.to)[0]]];
        for (const [from, to] of pairs) {
            if (typeof from?.value !== "string" || typeof to?.value !== "string") continue;
            const start = Date.parse(from.value), end = Date.parse(to.value);
            if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
            if (start > end) return refuse(from.at, `Start datetime ${shown(from.value)} is greater than end datetime ${shown(to.value)}.`);
            if (rule.maxHours !== undefined && end - start > rule.maxHours * 3_600_000)
                return refuse(to.at, `Time entry cannot have duration more than ${rule.maxHours} hours.`);
        }
        return undefined;
    }
    for (const { at, value } of valuesAt(body, rule.at)) {
        switch (rule.kind) {
            case "length": {
                if (typeof value !== "string") break;
                const length = (rule.trim ? value.trim() : value).length;
                if ((rule.min !== undefined && length < rule.min) || (rule.max !== undefined && length > rule.max)) return refuse(at, rule.message);
                break;
            }
            case "forbid":
                if (typeof value === "string" && rule.pattern.test(value)) return refuse(at, rule.message, rule.code);
                break;
            case "match":
                if (typeof value === "string" && !rule.pattern.test(value)) return refuse(at, rule.message);
                break;
            case "number": {
                const n = number(value);
                if (n !== undefined && ((rule.min !== undefined && n < rule.min) || (rule.max !== undefined && n > rule.max))) return refuse(at, rule.message);
                break;
            }
            case "int32":
                if (typeof value === "number" && Number.isInteger(value) && Math.abs(value) > INT32_MAX)
                    return refuse(at, `JSON parse error: Numeric value (${value}) out of range of int (-2147483648 - 2147483647)`, 3002);
                break;
            case "items":
                if (Array.isArray(value) && ((rule.min !== undefined && value.length < rule.min) || (rule.max !== undefined && value.length > rule.max)))
                    return refuse(at, rule.message);
                break;
            case "dateTime":
                if (typeof value === "string" && !(DATE_TIME.test(value) && Number.isFinite(Date.parse(value))))
                    return refuse(at, rule.message(at.split(".").at(-1)!.replace(/\[\d+\]$/, "")));
                break;
            case "negativeDuration":
                if (typeof value === "string" && /^-|^P(?:T)?-|T-/.test(value)) return refuse(at, ESTIMATE_RANGE);
                break;
        }
    }
    return undefined;
}

/**
 * Clockify's measured refusal of this request body, or undefined when no measured limit refuses it. Only the first
 * refused value is reported, as Clockify answers one at a time. When two dates are malformed, Clockify named either
 * one between identical requests; this reports the first. Duplicate names need the workspace's records and are
 * left to Clockify (exact or padded duplicates of a tag, client, project, task, custom field, expense category or time
 * off policy, archived ones included, are refused; another case is accepted).
 */
export function inputLimitRefusal(operationName: string, body: unknown): InputLimitRefusal | undefined {
    for (const rule of rulesOf(operationName)) {
        const refusal = refusalOf(rule, body);
        if (refusal) return refusal;
    }
    return undefined;
}

/** The measured refusal as an input problem line, `body.name: Tag name cannot be longer than 100. (Clockify 400, code 501)`. */
export function inputLimitProblems(operationName: string, body: unknown): string[] {
    const refusal = inputLimitRefusal(operationName, body);
    return refusal ? [`${refusal.at}: ${refusal.message} (Clockify ${refusal.status}, code ${refusal.code})`] : [];
}

/** The most custom fields for time entries that a workspace can have with the status VISIBLE. */
export const VISIBLE_CUSTOM_FIELD_LIMIT = 5;

/**
 * Clockify's refusal of `customFields.createForWorkspace` or `customFields.updateForWorkspace` when the workspace
 * already has five visible custom fields for time entries, or undefined. This limit depends on the workspace, so pass its fields
 * (`customFields.listForWorkspace`), and for an update the ID of the changed field: a field that is visible already keeps
 * its place. Fields for users (`entityType` USER) and fields with another status do not count.
 */
export function visibleCustomFieldRefusal(
    body: { readonly status?: unknown; readonly entityType?: unknown },
    fields: readonly { readonly id?: string; readonly status?: unknown; readonly entityType?: unknown }[],
    customFieldId?: string,
): InputLimitRefusal | undefined {
    const counts = (field: typeof body) => field.status === "VISIBLE" && field.entityType !== "USER";
    const changed = fields.find(({ id }) => customFieldId !== undefined && id === customFieldId);
    if (!counts({ ...body, entityType: changed?.entityType ?? body.entityType })) return undefined;
    if (fields.filter((field) => field !== changed && counts(field)).length < VISIBLE_CUSTOM_FIELD_LIMIT) return undefined;
    return {
        status: 400, code: 4033, message: `You reached the limit of ${VISIBLE_CUSTOM_FIELD_LIMIT} visible custom fields.`, at: "body.status",
    };
}
