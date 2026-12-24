// Every writing command of the CLI. write-sweep.mjs says what a row holds and what is compared.
// The inputs have the names that Commander gives them: `triggerSource` for --trigger-source, `<name>` for an argument.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";

import { collectClassifiedLeaves } from "../../cli/src/commands/leaf-command.ts";
import { buildProgram } from "../../cli/src/index.ts";
import { driveCli } from "./drivers.mjs";
import {
    GONE, cents, colleague, day, hourPolicy, keptFilter, leavePolicies, me, midnight, nothingToChange, now, onDay, plan, planned, runningTimer, seeded,
    sweep, twoDays, unkept,
} from "./write-sweep.mjs";

const { projects: { joined: project, public: otherProject }, tasks: { joined: task, public: otherTask }, tag, client, group, policy } = seeded;
const { expenseCategory: category, entries: { own: entry } } = seeded;
const week = midnight(day(-5));

const folder = mkdtempSync(join(tmpdir(), "write-sweep-"));
after(() => rmSync(folder, { recursive: true, force: true }));
process.env.CLOCKIFY_HOME = folder; // no settings file of this machine
let files = 0;
/** A new file for this call, as the @file argument of a command. */
const file = (content) => {
    const path = join(folder, `${(files += 1)}.json`);
    writeFileSync(path, content);
    return `@${path}`;
};

const summary = JSON.stringify({
    dateRangeStart: midnight(day(-7)), dateRangeEnd: `${day(0)}T23:59:59Z`, exportType: "JSON", summaryFilter: { groups: ["PROJECT"] },
});
const lines = file('{"operation":"tags.create","body":{"name":"Sweep one"}}\n{"operation":"clients.create","body":{"name":"Sweep two"}}\n');

const entryInputs = {
    project: ["projectId", () => project.id], task: ["taskId", () => task.id], tag: ["tagIds", () => [tag.id]], end: "timeInterval.end", id: "id", duration: false,
};
const entryAnswer = { start: "timeInterval.start", startedAt: "timeInterval.start", duration: "timeInterval.duration" };
const expenseInputs = { amount: ["total", cents], category: "categoryId", date: ["date", midnight], user: "userId", project: "projectId", task: "taskId" };
const balanceInputs = { policy: "policyId", user: "userId", ...unkept("note", "start", "end") };
const anExpense = ({ cli }) =>
    cli("expenses", "create", "--amount", "5", "--category", category.id, "--date", day(-3), "--project", project.id, "--notes", "old");
const aBalance = async ({ cli, twin }) => {
    await cli("timeoff", "balance-assignment", "create", "--policy", policy.id, "--user", me, "--balance", "4", "--note", "BA");
    return twin.state.balanceAssignments[0];
};
const aSharedReport = ({ cli }) => cli("shared-reports", "create", "--name", "Sweep report", "--type", "SUMMARY", "--filter", summary, "--public");
const archive = (path, body) => ({ api }) => api("PUT", path, { ...body, archived: true });

const rows = {
    api: {
        table: "tags", as: { ...unkept("method", "path"), body: ["name", (body) => JSON.parse(body).name] },
        all: { method: "POST", path: "/workspaces/{workspaceId}/tags", body: '{"name":"Sweep tag"}' },
        more: { "a delete": { method: "DELETE", path: `/workspaces/{workspaceId}/time-entries/${entry.id}` } },
        but: { required: { refused: /./ }, "a delete": { table: "entries", id: () => entry.id, gone: true } },
        unsent: Object.fromEntries(
            ["--query", "--header", "--all", "--page-size", "--max-pages", "--require-complete", "--include-headers"].map((flag) => [flag, "for a read, or for the form of the answer"]),
        ),
    },
    apply: {
        given: async ({ cli }) => file(JSON.stringify(await cli("plan", file(JSON.stringify(plan))))),
        all: (reviewed) => ({ plan: reviewed, budget: plan.length, journal: join(folder, `journal-${(files += 1)}.sqlite`) }),
        also: () => planned,
        follows: ["duration"],
    },
    "approvals submit-for-user-with-type": {
        table: "approvals", as: { user: "owner.userId", type: false, period: false, periodStart: "dateRange.start" },
        otherwise: { "status.state": "PENDING" }, says: { status: "status.state" },
        all: { user: colleague, type: "TIMESHEET", periodStart: week, period: "WEEKLY" },
    },
    "approvals submit-with-type": {
        table: "approvals", as: { type: false, period: false, periodStart: ["dateRange.start", () => onDay(day(-5))] },
        otherwise: { "owner.userId": me, "status.state": "PENDING" }, says: { user: "owner.userId", status: "status.state" },
        all: { type: "TIMESHEET", periodStart: week, period: "WEEKLY" },
    },
    batch: {
        required: { source: lines },
        all: { source: lines, onError: "continue", concurrency: 2, maxRequests: 10 },
        more: { "a dry run": { source: lines, dryRun: true } },
        also: () => ({ "tags/+": { name: "Sweep one" }, "clients/+": { name: "Sweep two" } }),
        but: { "a dry run": { also: () => ({}) } },
    },
    "clients create": { table: "clients", all: { name: "Sweep client", note: "CN" } },
    "clients delete": {
        given: archive(`/clients/${client.id}`, { name: client.name }), table: "clients", gone: true,
        all: { id: client.id, yes: true }, also: () => ({ [`projects/${project.id}`]: { clientId: "", clientName: "" } }),
    },
    "clients update": {
        table: "clients", all: { id: client.id, name: "Renamed", note: "CN", address: "Street 1", archived: true },
        more: { "not archived": { id: client.id, name: "Again", archived: false } },
        but: { required: nothingToChange },
    },
    "entries delete": { table: "entries", gone: true, all: { id: entry.id } },
    "entries update": {
        table: "entries", says: { ...entryAnswer, end: "timeInterval.end", project: "projectId", task: "taskId" }, follows: ["timeInterval.timeZone", "timeInterval.duration"],
        as: { project: "projectId", task: "taskId", tag: "tagIds", start: "timeInterval.start", end: "timeInterval.end" },
        all: {
            id: entry.id, description: "words", project: otherProject.id, task: otherTask.id, tag: [tag.id], billable: true,
            start: `${day(-1)}T14:00:00Z`, end: `${day(-1)}T15:00:00Z`,
        },
        more: { "not billable": { id: entry.id, billable: false } },
        but: { required: nothingToChange },
    },
    "expenses create": {
        table: "expenses", as: expenseInputs, otherwise: { userId: me },
        all: { amount: 19.99, category: category.id, date: day(-1), user: colleague, project: project.id, task: task.id, notes: "EX", billable: true },
        more: { "not billable": { amount: 19.99, category: category.id, date: day(-1), project: project.id, billable: false } },
    },
    "expenses delete": { given: anExpense, table: "expenses", gone: true, all: ({ id }) => ({ id }) },
    "expenses update": {
        given: anExpense, table: "expenses", as: expenseInputs,
        all: ({ id }) => ({
            id, amount: 7.25, category: category.id, date: day(-2), user: me, project: otherProject.id, task: otherTask.id, notes: "new", billable: true,
        }),
        more: { "not billable": ({ id }) => ({ id, amount: 7.25, category: category.id, date: day(-2), user: me, billable: false }) },
    },
    "invoices create": {
        table: "invoices", as: { client: "clientId", issued: ["issuedDate", midnight], due: ["dueDate", midnight] },
        all: { client: client.id, number: "S-9", currency: "USD", issued: day(-2), due: day(20) },
        more: { "a time view": { client: client.id, number: "S-9", currency: "USD", issued: day(-2), due: day(20), timeViewMode: "AGGREGATED_TIME_VIEW" } },
        but: { "a time view": { refused: /No recording creates an invoice with a timeViewMode/ } },
    },
    log: {
        table: "entries", as: entryInputs, says: entryAnswer, otherwise: { "timeInterval.end": now }, stored: () => ({ "timeInterval.duration": "PT1H30M" }),
        all: { duration: "1h30m", description: "words", project: project.id, task: task.id, tag: [tag.id], billable: true, end: `${day(-1)}T15:00:00Z` },
        more: {
            "a decimal duration": { duration: "1.5h", description: "words" },
            "an end with an offset": { duration: "1h30m", description: "words", end: `${day(-1)}T15:00:00+02:00` },
            "an end without a zone": { duration: "1h30m", description: "words", end: `${day(-1)}T15:00:00` },
            "not billable": { duration: "1h30m", description: "words", project: project.id, billable: false },
        },
        but: { "an end without a zone": { stored: () => ({ "timeInterval.end": `${day(-1)}T23:00:00Z` }) } }, // the profile is in Los Angeles
    },
    "operations call": {
        table: "tags", id: () => tag.id, as: { operation: false, path: false, body: ["name", (body) => JSON.parse(body).name] }, otherwise: { archived: true },
        says: { tagId: "id" },
        all: { operation: "tags.update", path: [`tagId=${tag.id}`], body: '{"name":"Renamed","archived":true}' },
        more: { "a dry run": { operation: "tags.create", body: '{"name":"Sweep tag"}', dryRun: true } },
        but: { required: { refused: /tagId/ }, "a dry run": { table: undefined } },
        unsent: { "--query": "no write in the rows takes one", "--file": "a receipt is a file", "--output-file": "it only writes the answer to a file" },
    },
    "projects create": {
        table: "projects", as: { client: "clientId" }, all: { name: "Sweep project", client: client.id, color: "#FF5722", billable: true },
    },
    "projects delete": {
        given: archive(`/projects/${project.id}`), table: "projects", gone: true, all: { id: project.id, yes: true }, also: () => ({ [`tasks/${task.id}`]: GONE }),
    },
    "projects update": {
        given: ({ api }) => api("POST", "/clients", { name: "Other client" }),
        table: "projects", as: { client: "clientId" }, says: { clientName: false },
        all: ({ id }) => ({ id: project.id, name: "Renamed", client: id, color: "#FF5722", note: "PN", billable: true, archived: true }),
        more: { "flags off": { id: project.id, note: "n", billable: false, archived: false } },
        but: { required: nothingToChange },
    },
    "scheduling create": {
        table: "assignments", as: { user: "userId", project: "projectId", start: "period.start", end: "period.end", task: "taskId", publish: "published" },
        says: { publishScope: false },
        all: {
            user: me, project: project.id, start: midnight(day(5)), end: midnight(day(6)), hoursPerDay: 4.5, task: task.id, note: "SN",
            billable: true, includeNonWorkingDays: true, publish: true,
        },
    },
    "shared-reports create": {
        table: "sharedReports", as: { public: "isPublic", filter: keptFilter }, all: { name: "Sweep report", type: "SUMMARY", filter: summary, public: true },
        more: { private: { name: "Sweep report", type: "SUMMARY", filter: summary, public: false } },
    },
    "shared-reports delete": { given: aSharedReport, table: "sharedReports", gone: true, all: ({ id }) => ({ id }) },
    "shared-reports update": {
        // The first update writes empty lists into the record, and "ABSOLUTE" as the kind of the date range (live-link-parts.json row 17).
        given: aSharedReport, table: "sharedReports", as: { public: "isPublic", filter: keptFilter }, follows: ["visibleToUsers", "visibleToUserGroups"], otherwise: { "filter.dateRangeType": "ABSOLUTE" },
        all: ({ id }) => ({ id, name: "Second report", type: "SUMMARY", filter: summary, public: false, fixedDate: true, visibleToUsers: [me], visibleToUserGroups: [group.id] }),
        more: { "public, with open dates": ({ id }) => ({ id, name: "Second report", public: true, fixedDate: false }) },
        but: { required: { refused: /needs a change/ } },
    },
    start: {
        table: "entries", as: entryInputs, says: entryAnswer, otherwise: { "timeInterval.start": now, "timeInterval.end": null },
        all: { description: "words", project: project.name, task: task.name, tag: [tag.name], billable: true },
        more: { "not billable": { description: "words", project: project.name, billable: false } },
    },
    stop: {
        given: runningTimer, table: "entries", id: (sent, { id }) => id, as: entryInputs, says: entryAnswer, otherwise: { "timeInterval.end": now },
        follows: ["timeInterval.duration", "timeInterval.timeZone"],
        all: ({ id }) => ({ id, project: project.id, task: task.id, tag: [tag.id], description: "done" }),
    },
    "tags create": { table: "tags", all: { name: "Sweep tag" } },
    "tags delete": { given: archive(`/tags/${tag.id}`, { name: tag.name }), table: "tags", gone: true, all: { id: tag.id } },
    "tags update": {
        table: "tags", all: { id: tag.id, name: "Renamed", archived: true }, more: { "not archived": { id: tag.id, name: "Again", archived: false } },
        but: { required: nothingToChange },
    },
    "tasks create": {
        table: "tasks", as: { project: "projectId", assignee: "assigneeIds" }, all: { project: project.id, name: "Sweep task", billable: true, estimate: "PT2H", assignee: [me] },
        // The workspace setting taskBillableEnabled is off, so the task follows its project.
        but: { all: { warns: /billable/, stored: () => ({ billable: false }) } },
    },
    "tasks delete": {
        given: ({ api }) => api("PUT", `/projects/${project.id}/tasks/${task.id}`, { name: task.name, status: "DONE" }),
        table: "tasks", gone: true, all: { project: project.id, id: task.id, yes: true },
    },
    "tasks update": {
        table: "tasks", as: { project: "projectId", assignee: "assigneeIds" }, follows: ["assigneeId"],
        all: { project: project.id, id: task.id, name: "Renamed", status: "DONE", estimate: "PT3H", billable: true, assignee: [me] },
        more: { "not billable": { project: project.id, id: task.id, name: "Renamed", billable: false } },
        but: { required: nothingToChange, all: { warns: /billable/, stored: () => ({ billable: false }) } },
    },
    "timeoff balance-assignment create": {
        table: "balanceAssignments", as: balanceInputs, all: { policy: policy.id, user: me, balance: 4, note: "BA" },
        more: { "for a period": { policy: policy.id, user: me, balance: 4, note: "BA", start: day(0), end: day(30) } },
        but: { "for a period": { refused: /Date range must be null/ } },
    },
    "timeoff balance-assignment delete": {
        given: aBalance, table: "balanceAssignments", as: balanceInputs, gone: true, all: ({ id }) => ({ id, policy: policy.id, user: me, note: "del" }),
    },
    "timeoff balance-assignment update": {
        given: aBalance, table: "balanceAssignments", as: { ...balanceInputs, change: false }, stored: ({ change }) => ({ balance: 4 + change }), follows: ["accrued"],
        says: { balanceChange: false },
        all: ({ id }) => ({ id, policy: policy.id, user: me, change: -1, note: "less" }),
        more: { "for a period": ({ id }) => ({ id, policy: policy.id, user: me, change: -1, note: "less", start: day(0), end: day(30) }) },
        but: { "for a period": { refused: /Date range must be null/ } },
    },
    "timeoff submit": {
        given: leavePolicies, table: "timeOffRequests",
        as: { policy: "policyId", start: false, end: false, days: false, halfDay: false, halfDayPeriod: false }, otherwise: { userId: me }, stored: twoDays,
        says: { user: "userId", status: "status.statusType" },
        all: { policy: policy.id, start: day(12), days: 2, note: "TN" },
        more: {
            "half a day": { policy: policy.id, start: day(12), days: 1, halfDay: true, halfDayPeriod: "FIRST_HALF" },
            hours: { policy: hourPolicy, start: `${day(12)}T15:00:00Z`, end: `${day(12)}T18:00:00Z` },
        },
        but: {
            required: { refused: /--days/ },
            "half a day": { stored: () => ({ timeOffPeriod: { halfDay: true, halfDayPeriod: "FIRST_HALF" }, "timeOffPeriod.period.start": onDay(day(12)) }) },
            hours: { stored: ({ start, end }) => ({ "timeOffPeriod.period": { start, end } }) },
        },
    },
    "users invite": {
        table: "users", all: { email: "new@example.com", sendEmail: false },
        but: { required: { refused: /No recording invites a person/ }, all: { refused: /No recording invites a person/ } },
    },
    "users update-profile": {
        table: "memberProfiles", as: { userId: false }, says: { userId: "id", message: false }, otherwise: { id: me },
        all: { userId: me, weekStart: "TUESDAY", workCapacity: "PT6H", workingDays: ["MONDAY", "TUESDAY"] },
        more: {
            name: { userId: me, name: "New Name" },
            "an image": { userId: me, imageUrl: "https://example.com/a.png" },
            "no image": { userId: me, removeImage: true },
        },
        but: {
            required: nothingToChange,
            name: { refused: /No recording changes a profile with name/ },
            "an image": { refused: /No recording changes a profile with imageUrl/ },
            "no image": { refused: /No recording changes a profile with removeProfileImage/ },
        },
    },
    "webhooks create": {
        table: "webhooks", as: { event: "webhookEvent", triggerSource: ["triggerSource", (ids) => ids.split(",")] },
        all: { name: "Hook", url: "https://example.com/a", event: "NEW_TIME_ENTRY", triggerSourceType: "PROJECT_ID", triggerSource: project.id },
    },
    "webhooks delete": {
        given: ({ api, workspaceId }) =>
            api("POST", "/webhooks", { name: "Hook", url: "https://example.com/a", webhookEvent: "NEW_PROJECT", triggerSourceType: "WORKSPACE_ID", triggerSource: [workspaceId] }),
        table: "webhooks", gone: true, all: ({ id }) => ({ id }),
    },
};

/** The words of a command for these inputs, and the names of the arguments and flags that they use. */
function words({ registeredArguments, options }, sent) {
    const used = [];
    const values = registeredArguments.filter((argument) => argument.name() in sent).map((argument) => {
        used.push(argument.name());
        return String(sent[argument.name()]);
    });
    const flags = Object.keys(sent).filter((name) => !used.includes(name)).flatMap((name) => {
        const option = options.find((candidate) => candidate.attributeName() === name && candidate.negate === (sent[name] === false));
        used.push(option.long);
        return typeof sent[name] === "boolean" ? [option.long] : [sent[name]].flat().map((value) => `${option.long}=${value}`);
    });
    return { argv: [...values, ...flags], used };
}

async function run(world, argv) {
    const { outcomeClass, data, raw } = await driveCli(world, argv);
    return outcomeClass === "ok" ? { ok: true, body: data } : { ok: false, body: raw };
}

const writing = collectClassifiedLeaves(buildProgram()).filter(({ risk }) => risk === "write" || risk === "destructive");
sweep(rows, new Map(writing.map(({ command, path }) => [path.join(" "), {
    required: [
        ...command.registeredArguments.filter((argument) => argument.required).map((argument) => argument.name()),
        ...command.options.filter((option) => option.mandatory).map((option) => option.attributeName()),
    ],
    inputs: [...command.registeredArguments.map((argument) => argument.name()), ...command.options.map((option) => option.long)],
    callWith: (world) => ({
        call: async (sent) => {
            const { argv, used } = words(command, sent);
            return { ...(await run(world, [...path, ...argv])), used };
        },
        cli: async (...argv) => {
            const { ok, body } = await run(world, argv);
            if (!ok) throw new Error(`${argv.join(" ")}: ${JSON.stringify(body)}`);
            return body;
        },
    }),
}])));
