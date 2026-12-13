import { fileURLToPath } from "node:url";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";

import { createMockClockifyServer } from "../scripts/mock-clockify-server.mjs";

const matrix = fileURLToPath(new URL("../spec/evidence/role-access-matrix.json", import.meta.url));
const sandbox = createMockClockifyServer({ roleProfile: { matrix, role: "owner", profile: "a" } });
try {
    const client = createClockifyClient({ apiKey: "mock", baseUrl: await sandbox.listen() });
    const ws = await client.workspace(sandbox.workspaceId).withSettings("owner");
    const project = await ws.projects.ensure("Handover");
    const reused = await ws.projects.ensure("Handover");
    const { returned } = await ws.work.log({
        project: project.resolved.name, description: "Spring shift", date: "2026-03-08", time: "01:30",
        timeZone: "America/Los_Angeles", duration: "2h",
    });
    const { start, end } = returned.timeInterval;
    const elapsedSeconds = (Date.parse(end) - Date.parse(start)) / 1000;
    if (elapsedSeconds !== 7200 || reused.created || reused.sent) throw new Error("Unexpected shift or duplicate project");
    console.log({ elapsedSeconds, projectCreates: Number(project.created) + Number(reused.created), start, end });
} finally {
    await sandbox.close();
}
