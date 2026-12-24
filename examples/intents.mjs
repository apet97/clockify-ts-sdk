import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";

import { createClockifyEmulator } from "../testkit/emulator.mjs";

const sandbox = createClockifyEmulator({ rateLimit: false });
try {
    const client = createClockifyClient({ apiKey: "offline", fetch: sandbox.fetch });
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
