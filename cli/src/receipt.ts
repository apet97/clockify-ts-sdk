import type { CliConfig } from "./config.js";
import { printObject, type OutputOptions, type OutputRecord } from "./output.js";

interface CliEntityRef {
    type: string;
    id: string;
    name?: string;
}

interface CliChangeSet {
    created?: CliEntityRef[];
    updated?: CliEntityRef[];
    deleted?: CliEntityRef[];
    reused?: CliEntityRef[];
}

interface CliNextAction {
    command: string;
    reason?: string;
}

export interface CliReceipt {
    ok: true;
    action: string;
    entity: string;
    ids: Record<string, string>;
    data: OutputRecord;
    changed?: CliChangeSet;
    warnings?: string[];
    next?: CliNextAction[];
}

/**
 * The global options that make a follow-up command address the profile, workspace and host this command used, even
 * when it runs later in a shell whose defaults differ. A key never goes in: a profile names where it is stored.
 */
export function followUpSelectors(config: CliConfig): string[] {
    const words: string[] = [];
    if (config.profile !== undefined) words.push("--profile", config.profile);
    if (config.workspaceId !== undefined) words.push("--workspace", config.workspaceId);
    if (config.baseUrl !== undefined && URL.canParse(config.baseUrl)) {
        const url = new URL(config.baseUrl);
        words.push("--base-url", url.origin + (url.pathname === "/" ? "" : url.pathname));
    } else if (config.region !== undefined || config.subdomain !== undefined) {
        if (config.region !== undefined) words.push("--region", config.region);
        if (config.subdomain !== undefined) words.push("--subdomain", config.subdomain);
    } else {
        // The default host is named too, so that a host set later in the shell does not take the command elsewhere.
        words.push("--region", "global");
    }
    return words;
}

const remembered = new WeakMap<object, readonly string[]>();

/** Keeps the selectors of this run for its failure, which is printed after the command's own context is gone. */
export function rememberFollowUp(program: object, selectors: readonly string[]): void {
    remembered.set(program, selectors);
}

export function rememberedFollowUp(program: object | undefined): readonly string[] | undefined {
    return program === undefined ? undefined : remembered.get(program);
}

/** Every `clk115 …` command quoted in a text, with the selectors of this run in front. */
export function followUpText(text: string, output: Pick<OutputOptions, "followUp">): string {
    return text.replace(/`(clk115 [^`]+)`/g, (_match, command: string) => `\`${followUpCommand(command, output)}\``);
}

/** One word for a POSIX shell: as it is when it is safe, otherwise single-quoted. */
export function shellWord(value: string): string {
    return /^[A-Za-z0-9_./:@%+=,-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\"'\"'")}'`;
}

/** A `clk115` command with the selectors of this run in front, once. */
export function followUpCommand(command: string, output: Pick<OutputOptions, "followUp">): string {
    const selectors = output.followUp;
    if (selectors === undefined || selectors.length === 0 || !command.startsWith("clk115 ")) return command;
    const prefix = `clk115 ${selectors.map(shellWord).join(" ")} `;
    return command.startsWith(prefix) ? command : prefix + command.slice("clk115 ".length);
}

export function printReceipt(receipt: CliReceipt, output: OutputOptions): void {
    const payload = {
        ...receipt.data,
        ok: receipt.ok,
        action: receipt.action,
        entity: receipt.entity,
        ids: receipt.ids,
        changed: receipt.changed ?? {},
        warnings: receipt.warnings ?? [],
        next: (receipt.next ?? []).map((action) => ({ ...action, command: followUpCommand(action.command, output) })),
    };

    printObject(output.mode === "json" || output.mode === "ndjson" ? payload : receipt.data, output);
}
