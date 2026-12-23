import { Command, InvalidArgumentError } from "commander";

import type { GlobalFlags } from "./config.js";
import { UsageError } from "./failure.js";
import type { OutputMode, OutputOptions } from "./output.js";

export const OUTPUT_MODES: readonly OutputMode[] = ["table", "json", "ndjson", "csv"];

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

export function resolveFlags(program: Command): OutputOptions {
    const opts = program.opts<{
        json?: boolean;
        color?: boolean;
        output?: string;
        compact?: boolean;
        select?: string;
        fields?: string[];
    }>();
    const jsonShaping = opts.select !== undefined || opts.compact === true;
    let mode = resolveMode(opts.output, opts.json);
    if (jsonShaping && (mode === "table" || mode === "csv")) {
        if (opts.output !== undefined) {
            throw new UsageError(
                `--select and --compact shape JSON output; use them with --output json or ndjson, not --output ${mode}.`,
            );
        }
        mode = "json";
    }
    const resolved: OutputOptions = { mode, ...colorOptions(opts.color) };
    if (opts.compact) resolved.compact = true;
    if (opts.select !== undefined) resolved.select = opts.select;
    if (opts.fields !== undefined) resolved.fields = opts.fields;
    return resolved;
}

export function resolveFlagsSafe(program: Command): OutputOptions {
    try {
        return resolveFlags(program);
    } catch {
        return { mode: "table", ...colorOptions(program.opts<{ color?: boolean }>().color) };
    }
}

/** The output that a command line asks for, when commander stopped at a bad value and did not read the options after it. */
export function askedOutput(argv: readonly string[]): OutputOptions {
    const asked = new Command()
        .exitOverride()
        .configureOutput({ outputError: () => undefined })
        .option("--json")
        .option("--compact")
        .option("--select <path>")
        .option("--no-color")
        .option("--output <mode>", "", (mode: string, earlier?: string) => OUTPUT_MODES.some((known) => known === mode) ? mode : earlier ?? "");
    try {
        asked.parseOptions(argv.slice(2));
    } catch {
        // An option without its value ends the line. What came before it counts.
    }
    if (asked.getOptionValue("output") === "") asked.setOptionValue("output", undefined);
    return resolveFlagsSafe(asked);
}

/** Their help gives the empty value a meaning. */
const EMPTY_LISTS = ["--visible-to-users", "--visible-to-user-groups"];

/**
 * Refuses an empty value, which an unset shell variable gives. To treat it as "not given" would write to the default
 * workspace or drop a filter. Only an option for text (`<text>`) can be empty.
 */
export function refuseEmptyValues(command: Command): void {
    for (const option of command.options) {
        const name = option.attributeName();
        if (option.flags.endsWith("<text>") || EMPTY_LISTS.includes(option.long ?? "") || command.getOptionValueSource(name) !== "cli") continue;
        const values = [command.getOptionValue(name) as unknown].flat();
        if (values.some((value) => typeof value === "string" && value.trim() === "")) {
            throw new UsageError(`${option.long ?? option.flags} has an empty value. Give a value, or leave the option out.`);
        }
    }
}

function colorOptions(colorFlag: boolean | undefined): Pick<OutputOptions, "color" | "errorColor"> {
    return {
        color: colorEnabled(colorFlag, process.stdout),
        errorColor: colorEnabled(colorFlag, process.stderr),
    };
}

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

export function parseFields(value: string): string[] {
    const fields = value.split(",").map((field) => field.trim()).filter(Boolean);
    if (fields.length === 0) throw new InvalidArgumentError("Provide at least one field name.");
    return fields;
}

export function globalFlags(program: Command): GlobalFlags {
    const opts = program.opts<{
        workspace?: string;
        baseUrl?: string;
        region?: string;
        subdomain?: string;
        profile?: string;
    }>();
    const out: GlobalFlags = {};
    if (opts.workspace) out.workspace = opts.workspace;
    if (opts.baseUrl) out.baseUrl = opts.baseUrl;
    if (opts.region) out.region = opts.region;
    if (opts.subdomain) out.subdomain = opts.subdomain;
    if (opts.profile) out.profile = opts.profile;
    return out;
}
