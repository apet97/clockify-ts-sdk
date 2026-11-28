/**
 * Global-flag resolution shared by the entrypoint and every command module.
 * Lives outside `index.ts` so command modules do not import the entrypoint
 * (which imports them back), and so the entrypoint stays a thin wiring file.
 */
import { InvalidArgumentError, type Command } from "commander";

import type { GlobalFlags } from "./config.js";
import { UsageError } from "./failure.js";
import type { OutputMode, OutputOptions } from "./output.js";

const OUTPUT_MODES: readonly OutputMode[] = ["table", "json", "ndjson"];

/**
 * Decide whether ANSI color may be written to one stream.
 *
 * Precedence, highest first: `--no-color`, then a non-empty `NO_COLOR`
 * (https://no-color.org), then `FORCE_COLOR` (`0`/`false` disables, any other
 * non-empty value enables even when the stream is piped), then whether the
 * stream itself is a terminal that is not `TERM=dumb`.
 *
 * `@types/node` declares `isTTY` as a required boolean, but Node only sets it
 * on TTY streams and leaves it `undefined` otherwise. The parameter type states
 * that reality, so the `=== true` check is necessary rather than always-true.
 */
export function colorEnabled(
    colorFlag: boolean | undefined,
    stream: { isTTY?: boolean },
    env: NodeJS.ProcessEnv = process.env,
): boolean {
    if (colorFlag === false) return false;
    if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") return false;
    const forced = env.FORCE_COLOR;
    if (forced !== undefined && forced !== "") return forced !== "0" && forced !== "false";
    return stream.isTTY === true && env.TERM !== "dumb";
}

/**
 * Resolve the global output flags into the shared {@link OutputOptions} shape.
 * stdout and stderr are decided independently: `clk115 … 2> err.log` must not
 * write escape codes into the log just because stdout is a terminal.
 *
 * `--select` and `--compact` only shape JSON, so on their own they imply
 * `--output json` rather than being silently dropped by the table renderer.
 * Pairing either with an explicit `--output table` is a usage error.
 */
export function resolveFlags(program: Command): OutputOptions {
    const opts = program.opts<{
        json?: boolean;
        color?: boolean;
        output?: string;
        compact?: boolean;
        select?: string;
    }>();
    const jsonShaping = opts.select !== undefined || opts.compact === true;
    let mode = resolveMode(opts.output, opts.json);
    if (jsonShaping && mode === "table") {
        if (opts.output === "table") {
            throw new UsageError(
                "--select and --compact shape JSON output; use them with --output json or ndjson, not --output table.",
            );
        }
        mode = "json";
    }
    const resolved: OutputOptions = { mode, ...colorOptions(opts.color) };
    if (opts.compact) resolved.compact = true;
    if (opts.select !== undefined) resolved.select = opts.select;
    return resolved;
}

/**
 * Like {@link resolveFlags} but never throws: an invalid `--output` in the
 * error path falls back to a plain table reporter. Unreachable from argv since
 * {@link parseOutputMode} rejects at parse time; retained as defence-in-depth
 * for programmatic callers that set the option value directly.
 */
export function resolveFlagsSafe(program: Command): OutputOptions {
    try {
        return resolveFlags(program);
    } catch {
        return { mode: "table", ...colorOptions(program.opts<{ color?: boolean }>().color) };
    }
}

function colorOptions(colorFlag: boolean | undefined): Pick<OutputOptions, "color" | "errorColor"> {
    return {
        color: colorEnabled(colorFlag, process.stdout),
        errorColor: colorEnabled(colorFlag, process.stderr),
    };
}

/**
 * Commander option parser for the global `--output` flag. Rejects an
 * unsupported mode at PARSE time with `commander.InvalidArgumentError` so the
 * process exits 2 (the documented usage-error code in docs/cli-contract.json).
 */
export function parseOutputMode(value: string): OutputMode {
    const match = OUTPUT_MODES.find((mode) => mode === value);
    if (!match) {
        throw new InvalidArgumentError(`Provide one of: ${OUTPUT_MODES.join(", ")}.`);
    }
    return match;
}

function resolveMode(output: string | undefined, json: boolean | undefined): OutputMode {
    if (output === undefined) {
        return json ? "json" : "table";
    }
    const match = OUTPUT_MODES.find((mode) => mode === output);
    if (!match) {
        throw new Error(
            `Unsupported output mode "${output}". Provide one of: ${OUTPUT_MODES.join(", ")}.`,
        );
    }
    return match;
}

/** Collect the connection-related global flags that feed `loadConfig`. */
export function globalFlags(program: Command): GlobalFlags {
    const opts = program.opts<{
        workspace?: string;
        baseUrl?: string;
        region?: string;
        subdomain?: string;
    }>();
    const out: GlobalFlags = {};
    if (opts.workspace) out.workspace = opts.workspace;
    if (opts.baseUrl) out.baseUrl = opts.baseUrl;
    if (opts.region) out.region = opts.region;
    if (opts.subdomain) out.subdomain = opts.subdomain;
    return out;
}
