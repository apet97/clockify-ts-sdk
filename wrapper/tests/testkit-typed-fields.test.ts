import { describe, expect, it, onTestFinished } from "vitest";

import { MOCK_ROLES, seedWorkspace, type SeedWorkspaceOptions } from "../../testkit/index.mjs";
import type { CapabilityEntity } from "../capabilities.js";
import { createClockifyClient } from "../create-client.js";
import { IntentRefusedError } from "../intents.js";
import type { WorkspaceChange, WorkspacePlan } from "../plan.js";

const values = {
    TXT: "Local note",
    NUMBER: 173,
    LINK: "https://example.invalid/entry",
    DROPDOWN_SINGLE: "Alpha",
    DROPDOWN_MULTIPLE: ["Alpha", "Beta"],
    CHECKBOX: true,
} satisfies Partial<Record<NonNullable<SeedWorkspaceOptions["customFieldType"]>, unknown>>;
const types = Object.keys(values) as (keyof typeof values)[];
const body = { description: "Field check", start: "2026-11-17T10:05:00Z", end: "2026-11-17T10:06:00Z" };

describe.each(types)("required and optional %s time-entry fields", (fieldType) => {
    it.each(MOCK_ROLES)("matches the %s controls without relying on the generator's row annotations", async (role) => {
        const mock = seedWorkspace({ role, scenarios: ["required-custom-fields"], customFieldType: fieldType });
        onTestFinished(() => mock.close());
        const sdk = createClockifyClient({ apiKey: "offline", baseUrl: await mock.listen(), retryPolicy: false });
        const ws = (await sdk.workspace(mock.workspaceId).withSettings(role)).withContext({ recordedSettings: "0.11", region: "global", userId: mock.userId });
        const field = mock.state.customFields.find((item) => item.type === fieldType && item.required === true)!;
        expect(field.id).toBeTypeOf("string");
        const typed = { fieldTarget: "TIMEENTRY", fieldType, ...(fieldType === "CHECKBOX" && { checkboxDefault: null }) } as const;
        // Text omission on the original route also covers the initial legacy control.
        const context = { kiosk: false, requiredCustomField: true, ...(fieldType === "TXT" ? {} : typed) };
        const current = ws.withContext({ entity: context });
        const before = mock.requests.length;
        await expect(current.work.log({ start: body.start, duration: "1m", description: body.description }))
            .rejects.toBeInstanceOf(IntentRefusedError);
        expect(mock.requests).toHaveLength(before);
        const link = { projectId: mock.fixtures.projects.public.id };
        const plan = await ws.plan([{ key: "with-project", action: "timeEntries.create", body: { ...body, ...link }, entity: context }]);
        const restored = JSON.parse(JSON.stringify(plan)) as WorkspacePlan;
        expect(restored.items[0]?.capability.status).toBe("restricted");
        await expect(ws.apply(restored, { budget: 1 })).rejects.toMatchObject({ code: "restricted" });
        expect(mock.requests.every(({ method }) => method === "GET")).toBe(true);
        const own = { subject: "self", locked: false, approved: false, task: false, kiosk: false } as const;
        for (const requiredCustomField of [true, false]) {
            field.required = requiredCustomField;
            for (const project of [true, false]) {
                const input = { ...body, ...(project && link), userId: mock.userId };
                const facts = {
                    ...own, ...typed, project, requiredCustomField,
                    ...(project && { archived: false, visibility: "public" as const }),
                };
                const omitted = { ...facts, customFieldSupplied: false };
                const supplied = { ...facts, customFieldSupplied: true, ...(fieldType === "CHECKBOX" && { customFieldChecked: true }) };
                const predict = (entity: CapabilityEntity) => ws.can("timeEntries.createForUser", { entity });
                const prediction = predict(omitted);
                expect(prediction).toMatchObject({ status: requiredCustomField ? "restricted" : "supported", evidence: "observed" });
                expect(predict({ ...omitted, kiosk: true }).status).toBe("unknown");
                expect(predict({ ...omitted, task: true }).status).toBe("unknown");
                if (requiredCustomField) {
                    await expect(ws.timeEntries.createForUser(input)).rejects.toMatchObject({ statusCode: 400 });
                    expect(predict(supplied).status).toBe("supported");
                    const value = values[fieldType];
                    const customFields = [{ customFieldId: String(field.id), value, sourceType: "WORKSPACE" as const }];
                    const saved = await ws.timeEntries.createForUser({ ...input, customFields });
                    const fetched = await ws.timeEntries.get({ timeEntryId: saved.id! });
                    expect(fetched.customFieldValues).toMatchObject([{ customFieldId: field.id, value }]);
                    if (fieldType === "CHECKBOX") {
                        expect(predict({ ...facts, customFieldSupplied: true }).status).toBe("unknown");
                        expect(predict({ ...supplied, checkboxDefault: true }).status).toBe("unknown");
                        expect(predict({ ...supplied, customFieldChecked: false }).status).toBe("supported");
                        const unchecked = await ws.timeEntries.createForUser({ ...input,
                            customFields: [{ customFieldId: String(field.id), value: false, sourceType: "WORKSPACE" }],
                        });
                        const again = await ws.timeEntries.get({ timeEntryId: unchecked.id! });
                        expect(again.customFieldValues).toMatchObject([{ customFieldId: field.id, value: false }]);
                    }
                } else {
                    expect(predict(supplied).status).toBe("unknown");
                    await expect(ws.timeEntries.createForUser(input)).resolves.toMatchObject({ userId: mock.userId });
                }
            }
        }
    });
});

describe.each(types.flatMap((fieldType) => [false, true].map((project) => ({ fieldType, project }))))(
    "stopping a timer with a $fieldType field and project=$project", ({ fieldType, project }) => {
        it.each(MOCK_ROLES)("warns %s at start, refuses the missing field locally and accepts the optional control", async (role) => {
            for (const requiredCustomField of [true, false]) {
                const mock = seedWorkspace({ role, scenarios: ["required-custom-fields"], customFieldType: fieldType });
                onTestFinished(() => mock.close());
                mock.state.customFields.find((row) => row.type === fieldType)!.required = requiredCustomField;
                const client = createClockifyClient({ apiKey: "offline", baseUrl: await mock.listen(), retryPolicy: false });
                const entity = { requiredCustomField, approved: false, kiosk: false,
                    ...(project && { archived: false, visibility: "public" as const }),
                    ...(fieldType !== "TXT" && { fieldTarget: "TIMEENTRY" as const, fieldType }),
                    ...(fieldType === "CHECKBOX" && { checkboxDefault: null }),
                };
                const ws = (await client.workspace(mock.workspaceId).withSettings(role))
                    .withContext({ recordedSettings: "0.11", userId: mock.userId, region: "global", entity });
                const projectId = mock.fixtures.projects.public.id;
                const started = await ws.work.start({
                    start: body.start, description: "Field timer", ...(project && { project: { id: projectId } }),
                });
                const timer = mock.state.entries.find((row) => row.id === started.returned.id)!;
                expect(timer.projectId).toBe(project ? projectId : null);
                if (requiredCustomField) {
                    expect(started.warnings.join(" ")).toMatch(/stop.*required custom field/);
                    await expect(ws.work.stop({ end: body.end })).rejects.toBeInstanceOf(IntentRefusedError);
                    expect(mock.requests.every(({ method }) => method !== "PATCH")).toBe(true);
                    expect(timer.timeInterval).toMatchObject({ end: null });
                    if (fieldType === "CHECKBOX") {
                        const field = mock.state.customFields.find((row) => row.type === fieldType)!;
                        timer.customFieldValues = [{ customFieldId: field.id, value: false }];
                        // The user filled the field since the start. No observed SDK refusal
                        // applies. The mock returns its own unmeasured-control response.
                        await expect(ws.work.stop({ end: body.end })).rejects.toMatchObject({ statusCode: 404 });
                        expect(mock.requests.filter(({ method }) => method === "PATCH")).toHaveLength(1);
                    }
                } else {
                    expect(started.warnings.join(" ")).not.toMatch(/required custom field/);
                    const stopped = await ws.work.stop({ end: body.end });
                    expect(stopped.warnings).toEqual([]);
                    expect(stopped.returned?.id).toEqual(started.returned.id);
                    expect(mock.requests.filter(({ method }) => method === "PATCH")).toHaveLength(1);
                }
            }
        });
    },
);

it("refuses malformed serialized field types before even reading the workspace", async () => {
    const mock = seedWorkspace({ scenarios: ["required-custom-fields"] });
    onTestFinished(() => mock.close());
    const ws = createClockifyClient({ apiKey: "offline", baseUrl: await mock.listen() }).workspace(mock.workspaceId);
    for (const fieldType of [null, ["TXT"], "TEXT", "NUMBER ", 1]) {
        const data = [{ key: "invalid", action: "timeEntries.create", body, entity: { fieldType } }];
        await expect(ws.plan(JSON.parse(JSON.stringify(data)) as WorkspaceChange[])).rejects.toThrow(/fieldType/);
    }
    expect(mock.requests).toHaveLength(0);
});
