import { expectTypeOf } from "expect-type";
import { test } from "vitest";

import { createClockifyClient } from "@apet97/clockify115-sdk";
import {
    approvalRequestId, groupId, parseReceiptFileId, receiptFileId, sharedReportId, templateId, type ReceiptFileId,
    invoiceId, paymentId, parsePaymentId, type ApprovalRequestId, type GroupId, type PaymentId,
    durationSeconds, majorToMinor, majorUnits, minorToMajor, minorUnits, parseDuration, parseId,
    parseMinorUnits, projectId, reportedMinorUnits, roundDuration, roundMinorUnits, tagId, userId,
    workspaceId, type DurationSeconds, type MajorUnits, type MinorUnits, type ProjectId, type ReportedMinorUnits,
    type UserId, type WorkspaceId,
} from "@apet97/clockify115-sdk/domain";
import { toMajor } from "@apet97/clockify115-sdk/money";
import { reportQuery } from "@apet97/clockify115-sdk/report-query";

import { seedWorkspace } from "../../../testkit/scenarios.mjs";

const raw: string = "a".repeat(24);
const scope = workspaceId(raw);
const actor = userId(raw);
const project = projectId(raw);
const client = createClockifyClient({ apiKey: "offline" });
const ws = client.workspace(scope);
const seconds = parseDuration("90m");

test("major, minor, fractional minor and elapsed units cannot be interchanged", () => {
    const major = majorUnits(12.34);
    const cents = majorToMinor(major);
    expectTypeOf(cents).toEqualTypeOf<MinorUnits>();
    expectTypeOf(minorToMajor(cents)).toEqualTypeOf<MajorUnits>();
    expectTypeOf(parseMinorUnits("1234")).toEqualTypeOf<MinorUnits>();
    expectTypeOf<MajorUnits>().not.toExtend<Parameters<typeof minorToMajor>[0]>();
    expectTypeOf<number>().not.toExtend<MinorUnits>();
    // @ts-expect-error Major units cannot be used as minor units.
    minorToMajor(major);
    // @ts-expect-error Branded major units must be converted, never relabeled.
    minorUnits(major);
    // @ts-expect-error A raw number needs validation before this conversion.
    minorToMajor(1234);
    // @ts-expect-error The raw report might include a fraction of a minor unit.
    minorToMajor(reportedMinorUnits(10.5));
    minorToMajor(roundMinorUnits(reportedMinorUnits(10.5)));
    // @ts-expect-error Money cannot be used as a duration.
    roundDuration(cents, durationSeconds(10));
    // @ts-expect-error A checked duration is a different unit.
    majorToMinor(seconds);
    expectTypeOf(seconds).toEqualTypeOf<DurationSeconds>();
});

test("checked IDs retain their entity kind without changing existing SDK inputs", () => {
    expectTypeOf(parseId("group", raw)).toEqualTypeOf<GroupId>();
    expectTypeOf(groupId(raw)).toEqualTypeOf<GroupId>();
    expectTypeOf(parseId("approvalRequest", raw)).toEqualTypeOf<ApprovalRequestId>();
    expectTypeOf(approvalRequestId(raw)).toEqualTypeOf<ApprovalRequestId>();
    expectTypeOf(parseReceiptFileId(raw)).toEqualTypeOf<ReceiptFileId>();
    expectTypeOf(parsePaymentId(raw)).toEqualTypeOf<PaymentId>();
    expectTypeOf(paymentId(raw)).toEqualTypeOf<PaymentId>();
    // @ts-expect-error An invoice identifier cannot be relabeled as its payment.
    paymentId(invoiceId(raw));
    // @ts-expect-error Even a hexadecimal payment ID is a distinct kind.
    invoiceId(paymentId(raw));
    // @ts-expect-error A template cannot identify a shared report.
    sharedReportId(templateId(raw));
    // @ts-expect-error The expense attachment key is distinct from the report identifier.
    receiptFileId(sharedReportId(raw));
    expectTypeOf(parseId("project", raw)).toEqualTypeOf<ProjectId>();
    expectTypeOf<ProjectId>().toExtend<string>();
    // @ts-expect-error Cross-kind rebranding is not an ID conversion.
    userId(project);
    // Existing APIs continue to accept ordinary strings and numbers.
    client.workspace(raw).projects.get({ projectId: raw });
    client.timeEntries.listForUser({ workspaceId: raw, userId: raw });
    client.workspace(raw).projects.create({ name: "Hourly", hourlyRate: { amount: 1200 } });
    expectTypeOf(toMajor(1200)).toEqualTypeOf<number>();
});

test("scope, explicit references and durations reject unrelated brands while still accepting plain inputs", () => {
    const bound = ws.withContext({ userId: actor });
    bound.can("timeEntries.create", { entity: { userId: actor } });
    bound.work.log({ project: { id: project }, duration: seconds, tags: [{ id: tagId(raw) }] });
    bound.work.log({ project: raw, duration: 30 });
    // @ts-expect-error The target is a user.
    ws.can("timeEntries.create", { entity: { userId: project } });
    // @ts-expect-error A workspace ID is not the timer's user.
    ws.work.stop({ userId: scope });
    // @ts-expect-error A bare string means a name. Use { id: project } with a checked ID.
    ws.work.log({ project, duration: seconds });
    // @ts-expect-error Explicit project reference given a user ID.
    ws.work.start({ project: { id: actor } });
    // @ts-expect-error A monetary amount is not elapsed seconds.
    ws.work.log({ duration: minorUnits(60) });
    // @ts-expect-error Project IDs cannot be used as names.
    ws.projects.ensure(project);
});

test("testkit accepts raw fixtures and retains supplied SDK brands without an SDK dependency", () => {
    const mock = seedWorkspace({ workspaceId: scope, userId: actor, seed: { projects: [{ id: project }] } });
    expectTypeOf(mock.workspaceId).toEqualTypeOf<WorkspaceId>();
    expectTypeOf(mock.userId).toEqualTypeOf<UserId>();
    expectTypeOf(seedWorkspace({ workspaceId: raw }).workspaceId).toEqualTypeOf<string>();
    // @ts-expect-error Wrong entity type in a seed.
    seedWorkspace({ workspaceId: actor });
    // @ts-expect-error Wrong type in a project fixture.
    seedWorkspace({ seed: { projects: [{ id: scope }] } });
});

test("reports preserve fractions and return checked elapsed seconds", async () => {
    const query = reportQuery(ws, { from: "2026-12-01", through: "2026-12-07", timeZone: "UTC" });
    const report = await query.where({ users: [actor], projects: [project] }).summary();
    expectTypeOf(report.totals.seconds).toEqualTypeOf<DurationSeconds | undefined>();
    expectTypeOf(report.amounts.byCurrency[0]?.amounts.EARNED).toEqualTypeOf<ReportedMinorUnits | undefined>();
    query.where({ users: [raw], projects: [raw] });
    // @ts-expect-error Report filters check entity type.
    query.where({ users: [project] });
    // @ts-expect-error Durations are not page sizes.
    query.pages({ pageSize: seconds });
});
