// Serves the twin, the testkit's in-memory Clockify emulator, for the CLI, the MCP server or any other program on this
// machine. No key, no network. It prints the three variables that the CLI and the MCP server read. Ctrl+C ends it.
import { setTimeout } from "node:timers/promises";
import { createClockifyEmulator } from "@apet97/clockify115-testkit/emulator";

const local = createClockifyEmulator({ rateLimit: false, now: new Date().toISOString() });
const url = await local.listen();
console.log(`export CLOCKIFY_API_KEY=offline
export CLOCKIFY_WORKSPACE_ID=${local.workspaceId}
export CLOCKIFY_BASE_URL=${url}`);
let open = true;
for (const signal of ["SIGINT", "SIGTERM"])
    process.once(signal, () => {
        open = false;
        void local.close();
    });
// The clock of the twin moves only with advance(). The programs send the real time, so it follows the real clock.
while (open) {
    await setTimeout(50);
    await local.advance(Math.max(0, Date.now() - local.now()));
}
