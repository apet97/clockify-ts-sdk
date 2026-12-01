import type { Command } from "commander";

import type { ClockifyClient } from "../client.js";
import type { CliConfig, GlobalFlags } from "../config.js";

export interface Services {
    loadConfig: (flags?: GlobalFlags, env?: NodeJS.ProcessEnv) => CliConfig;
    buildClient: (config: CliConfig, command?: Command) => ClockifyClient | Promise<ClockifyClient>;
}

export type Registrar = (program: Command, services: Services) => void;
