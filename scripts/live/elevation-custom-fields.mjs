import { failRun, roleNames, runElevation } from "./elevation.mjs";

const usage = "Usage: elevation-custom-fields.mjs [fixture]. Run once without a fixture to create one disposable field. " +
    "Set it Required in the workspace's Time tracking settings, then pass the printed fixture name. The second pass owns cleanup.";
const fixture = process.argv[2];
if (fixture && !/^zz-sdk-test-\d{17}-required$/.test(fixture)) throw new TypeError(usage);
await runElevation("testkit", "custom-fields", async ({ clients, workspaceId, prefix, mark, last }) => {
    const ws = clients.owner.workspace(workspaceId);
    const list = () => ws.customFields.listForWorkspace({ "entity-type": "TIMEENTRY", "page-size": 50 });
    const entries = new Set();
    if (!fixture) {
        mark("custom-field-setup");
        const name = prefix + "required";
        const created = await ws.customFields.createForWorkspace({
            name, type: "TXT", entityType: "TIMEENTRY", required: true, status: "VISIBLE",
        });
        if (!created.id) throw new Error("missing_field_id");
        console.info("Created test field", name);
        const row = (await list()).find((item) => item.id === created.id);
        if (!row) throw new Error("missing_field");
        console.info("Workspace read-back", row.status === "VISIBLE", row.required === true);
        return;
    }
    mark("custom-field-read", { observed: "ui-kiosk-off-required-checked" });
    const field = (await list()).find((row) => row.name === fixture);
    if (!field?.id) throw new Error("missing_field");
    const customFieldId = field.id;
    let project;
    try {
        if (!field.required || field.status !== "VISIBLE") throw new Error("required_field_not_confirmed");
        mark("custom-field-project");
        project = await ws.projects.create({ name: prefix + "field", isPublic: true });
        await ws.customFields.listForProject({ projectId: project.id, "entity-type": ["TIMEENTRY"] });
        for (const role of roleNames) {
            for (const withProject of [false, true]) {
                mark(withProject ? "required-field-public-project" : "required-field-no-project", {
                    entity: { subject: "self", mode: "manual", locked: false, approved: false, project: withProject, requiredCustomField: true, kiosk: false },
                });
                try {
                    const entry = await clients[role].workspace(workspaceId).timeEntries.create({
                        ...(withProject && { projectId: project.id }), start: "2026-11-17T10:05:00Z",
                        end: "2026-11-17T10:15:00Z", description: prefix + "omitted",
                    });
                    if (!entry.id) throw new Error("missing_entry_id");
                    entries.add(entry.id);
                    last().observed = "omission-accepted";
                } catch (error) {
                    if (![400, 403].includes(error?.statusCode)) throw error;
                    last().observed = "omission-refused";
                }
            }
        }
    } finally {
        mark("cleanup");
        await ws.customFields.deleteForWorkspace({ customFieldId });
        for (const timeEntryId of entries) await ws.timeEntries.delete({ timeEntryId });
        if (project?.id) {
            await ws.projects.update({ projectId: project.id, name: project.name, archived: true });
            await ws.projects.delete({ projectId: project.id });
        }
        if ((await list()).some((row) => row.id === customFieldId)) throw new Error("cleanup_failed");
    }
}).catch(failRun);
