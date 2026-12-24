import { createClockifyClient } from "@apet97/clockify115-sdk";
import { vi } from "vitest";

import { createClockifyEmulator, type ClockifyEmulatorOptions } from "../../testkit/emulator.mjs";
import { loadConfig } from "../src/config.js";
import { main } from "../src/index.js";

/** The whole command line against the twin, with the twin's workspace as the default one of the environment. */
export function twinCli(options: ClockifyEmulatorOptions = {}) {
    const twin = createClockifyEmulator({ rateLimit: false, ...options });
    const client = createClockifyClient({ apiKey: "offline", retryPolicy: false, fetch: twin.fetch });
    const env = { CLOCKIFY_API_KEY: "offline", CLOCKIFY_WORKSPACE_ID: twin.workspaceId, CLOCKIFY_HOME: process.env.CLOCKIFY_HOME };
    const cli = async (...args: string[]) => {
        const out = vi.spyOn(console, "log").mockImplementation(() => undefined);
        const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
        const code = await main(["node", "clk115", ...args], { loadConfig: (flags) => loadConfig(flags, env), buildClient: () => client });
        const text = (spy: typeof out) => spy.mock.calls.map(([line]) => String(line)).join("\n");
        const printed = { code, out: text(out), err: text(err) };
        out.mockRestore();
        err.mockRestore();
        return printed;
    };
    return { twin, client, cli };
}
