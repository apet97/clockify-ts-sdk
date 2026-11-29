/**
 * Shell completion scripts for zsh, bash, and fish.
 *
 * Every script is generated from the live Commander tree, so a new command,
 * subcommand, or flag completes the moment it is registered — there is no
 * hand-maintained list to drift. Each shell gets the same model: the words
 * typed so far select a node of the tree, and that node offers its
 * subcommands, its own flags, and the global flags.
 */
import { InvalidArgumentError, type Command, type Option } from "commander";

import { KNOWN_REGIONS } from "./client.js";
import { TIME_VIEW_MODES } from "./commands/helpers.js";

export const COMPLETION_SHELLS = ["zsh", "bash", "fish"] as const;
type CompletionShell = (typeof COMPLETION_SHELLS)[number];

const BINARIES = ["clk115", "clockify115"] as const;

/**
 * Values for flags whose accepted set Commander does not model because they
 * use a custom parser. Flags declared with `Option.choices()` are picked up
 * from the tree and need no entry here.
 */
const FLAG_VALUES: Readonly<Record<string, readonly string[]>> = {
    "--output": ["table", "json", "ndjson"],
    "--region": KNOWN_REGIONS,
    "--time-view-mode": TIME_VIEW_MODES,
};

interface CompletionFlag {
    /** Every spelling, long first: `["--project", "-p"]`. */
    names: string[];
    description: string;
    takesValue: boolean;
    values: readonly string[];
}

interface CompletionNode {
    /** Space-joined command path; `""` is the root program. */
    path: string;
    subcommands: Array<{ name: string; description: string }>;
    flags: CompletionFlag[];
    /** Choices for the first positional argument, when it has a closed set. */
    argumentValues: readonly string[];
}

/** Commander option parser for the `completion [shell]` argument. */
export function parseCompletionShell(value: string | undefined): CompletionShell {
    const shell = (value ?? "zsh").toLowerCase();
    const match = COMPLETION_SHELLS.find((candidate) => candidate === shell);
    if (match === undefined) {
        throw new InvalidArgumentError(
            `completion shell must be one of: ${COMPLETION_SHELLS.join(", ")}`,
        );
    }
    return match;
}

/** Render the completion script for `shell` from the program's command tree. */
export function renderCompletion(shell: CompletionShell, program: Command): string {
    const nodes = collectNodes(program);
    if (shell === "zsh") return renderZsh(nodes);
    if (shell === "bash") return renderBash(nodes);
    return renderFish(nodes);
}

/** First line only, whitespace collapsed: descriptions become one-line hints. */
function oneLine(text: string): string {
    return (text.split("\n")[0] ?? "").replace(/\s+/g, " ").trim();
}

function toFlag(option: Option): CompletionFlag {
    const names = [option.long, option.short].filter((name): name is string => name != null);
    const long = option.long ?? "";
    return {
        names,
        description: oneLine(option.description),
        takesValue: option.required || option.optional,
        values: option.argChoices ?? FLAG_VALUES[long] ?? [],
    };
}

const HELP_FLAG: CompletionFlag = {
    names: ["--help", "-h"],
    description: "display help for command",
    takesValue: false,
    values: [],
};

/**
 * Walk the Commander tree into one node per command. `help` is Commander's
 * implicit root subcommand: it is real (`clk115 help status` works) but is
 * not present in `program.commands`, so it is added by hand.
 */
export function collectNodes(program: Command): CompletionNode[] {
    const nodes: CompletionNode[] = [];
    const visit = (command: Command, path: readonly string[]): void => {
        const isRoot = path.length === 0;
        const subcommands = command.commands.map((child) => ({
            name: child.name(),
            description: oneLine(child.description()),
        }));
        if (isRoot) subcommands.push({ name: "help", description: "display help for command" });
        const flags = command.options.filter((option) => !option.hidden).map(toFlag);
        if (isRoot) {
            flags.push({
                names: ["--version", "-V"],
                description: "output the version number",
                takesValue: false,
                values: [],
            });
        }
        flags.push(HELP_FLAG);
        nodes.push({
            path: path.join(" "),
            subcommands,
            flags: dedupeFlags(flags),
            argumentValues: command.registeredArguments[0]?.argChoices ?? [],
        });
        for (const child of command.commands) visit(child, [...path, child.name()]);
    };
    visit(program, []);
    return nodes;
}

/** `.version()` already registers `--version`; keep the first of any repeat. */
function dedupeFlags(flags: CompletionFlag[]): CompletionFlag[] {
    const seen = new Set<string>();
    return flags.filter((flag) => {
        const key = flag.names[0] ?? "";
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

/** Global flags are offered under every command, after the command's own. */
function flagsFor(node: CompletionNode, root: CompletionNode): CompletionFlag[] {
    return node === root ? node.flags : dedupeFlags([...node.flags, ...root.flags]);
}

function rootOf(nodes: CompletionNode[]): CompletionNode {
    const root = nodes.find((node) => node.path === "");
    if (root === undefined) throw new Error("completion tree has no root node");
    return root;
}

/** Every flag spelling, anywhere in the tree, that consumes the next word. */
function valueFlagNames(nodes: CompletionNode[]): string[] {
    const names = new Set<string>();
    for (const node of nodes) {
        for (const flag of node.flags) {
            if (flag.takesValue) for (const name of flag.names) names.add(name);
        }
    }
    return [...names].sort();
}

/** Flag spellings with a closed value set, grouped by that set. */
function flagValueTable(nodes: CompletionNode[]): Array<{ names: string[]; values: string[] }> {
    const byName = new Map<string, readonly string[]>();
    for (const node of nodes) {
        for (const flag of node.flags) {
            if (flag.values.length === 0) continue;
            for (const name of flag.names) byName.set(name, flag.values);
        }
    }
    return [...byName].map(([name, values]) => ({ names: [name], values: [...values] }));
}

/** Quote for a POSIX-style single-quoted word (bash, zsh). */
function shQuote(text: string): string {
    return `'${text.replaceAll("'", "'\\''")}'`;
}

/**
 * The path walk shared by bash and zsh: skip flags (and the value after a
 * value-taking flag), and extend `cmdpath` only with words that name a real
 * child of the current node. `wordAt` is the shell's expression for word `i`.
 *
 * The shell variables are deliberately not called `path` or `commands`: in zsh
 * those are special parameters (`path` is tied to `$PATH`, `commands` is the
 * command hash table), and shadowing them inside a completion function breaks
 * every external command it runs.
 */
function posixPathWalk(nodes: CompletionNode[], first: number, wordAt: string, limit: string): string {
    const paths = nodes.filter((node) => node.path !== "").map((node) => shQuote(node.path));
    const valueFlags = valueFlagNames(nodes).map(shQuote).join("|");
    return `  local cmdpath="" candidate word skip=0 i
  for (( i = ${first}; i < ${limit}; i++ )); do
    word="${wordAt}"
    if (( skip )); then skip=0; continue; fi
    case "$word" in
      ${valueFlags}) skip=1; continue ;;
      -*) continue ;;
    esac
    candidate="\${cmdpath:+$cmdpath }$word"
    case "$candidate" in
      ${paths.join("|")}) cmdpath="$candidate" ;;
    esac
  done`;
}

function renderBash(nodes: CompletionNode[]): string {
    const root = rootOf(nodes);
    const words = (items: readonly string[]): string => shQuote(items.join(" "));
    const nodeCases = nodes
        .map((node) => {
            const commands = [...node.subcommands.map((sub) => sub.name), ...node.argumentValues];
            const flags = flagsFor(node, root).flatMap((flag) => flag.names);
            return `    ${shQuote(node.path)}) subcmds=${words(commands)}; flags=${words(flags)} ;;`;
        })
        .join("\n");
    const valueCases = flagValueTable(nodes)
        .map(({ names, values }) => `    ${names.map(shQuote).join("|")}) values=${words(values)} ;;`)
        .join("\n");
    const valueFlags = valueFlagNames(nodes).map(shQuote).join("|");
    return `# bash completion for clk115 / clockify115.
# Generated by @apet97/clockify-cli-115 from its command tree.
_clk115_completion() {
  local cur="\${COMP_WORDS[COMP_CWORD]}" prev="" subcmds="" flags="" values=""
  if (( COMP_CWORD > 0 )); then prev="\${COMP_WORDS[COMP_CWORD-1]}"; fi
${posixPathWalk(nodes, 1, "${COMP_WORDS[i]}", "COMP_CWORD")}
  case "$prev" in
${valueCases}
    ${valueFlags}) COMPREPLY=(); return 0 ;;
  esac
  if [[ -n "$values" ]]; then
    COMPREPLY=( $(compgen -W "$values" -- "$cur") )
    return 0
  fi
  case "$cmdpath" in
${nodeCases}
  esac
  if [[ "$cur" == -* ]]; then
    COMPREPLY=( $(compgen -W "$flags" -- "$cur") )
  else
    COMPREPLY=( $(compgen -W "$subcmds" -- "$cur") )
  fi
}
${BINARIES.map((binary) => `complete -o default -F _clk115_completion ${binary}`).join("\n")}
`;
}

function renderZsh(nodes: CompletionNode[]): string {
    const root = rootOf(nodes);
    // `_describe` reads each entry as `name:description`; a colon inside the
    // name half would split early, so it is escaped.
    const entry = (name: string, description: string): string =>
        shQuote(`${name.replaceAll(":", "\\:")}:${description}`);
    const nodeCases = nodes
        .map((node) => {
            const commands = [
                ...node.subcommands.map((sub) => entry(sub.name, sub.description)),
                ...node.argumentValues.map((value) => entry(value, "")),
            ];
            const flags = flagsFor(node, root).flatMap((flag) =>
                flag.names.map((name) => entry(name, flag.description)),
            );
            return `    ${shQuote(node.path)})
      subcmds=(${commands.join(" ")})
      flags=(${flags.join(" ")})
      ;;`;
        })
        .join("\n");
    const valueCases = flagValueTable(nodes)
        .map(
            ({ names, values }) =>
                `    ${names.map(shQuote).join("|")}) compadd -- ${values.map(shQuote).join(" ")}; return ;;`,
        )
        .join("\n");
    const valueFlags = valueFlagNames(nodes).map(shQuote).join("|");
    return `#compdef ${BINARIES.join(" ")}
# zsh completion for clk115 / clockify115.
# Generated by @apet97/clockify-cli-115 from its command tree.
_clk115() {
  local -a subcmds flags
${posixPathWalk(nodes, 2, "${words[i]}", "CURRENT")}
  case "\${words[CURRENT-1]}" in
${valueCases}
    ${valueFlags}) _files; return ;;
  esac
  case "$cmdpath" in
${nodeCases}
  esac
  if [[ "\${words[CURRENT]}" == -* ]]; then
    _describe -t options 'option' flags
  else
    _describe -t commands 'command' subcmds
  fi
}
# Works both ways: autoloaded from $fpath (the file body IS the function, so
# run it), or sourced from ~/.zshrc (register it for both binaries).
if [[ "\${funcstack[1]}" == "_clk115" ]]; then
  _clk115 "$@"
else
${BINARIES.map((binary) => `  compdef _clk115 ${binary}`).join("\n")}
fi
`;
}

/** Quote for a fish single-quoted word: only `\\` and `'` are special. */
function fishQuote(text: string): string {
    return `'${text.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;
}

function renderFish(nodes: CompletionNode[]): string {
    const root = rootOf(nodes);
    const paths = nodes.filter((node) => node.path !== "").map((node) => fishQuote(node.path));
    const valueFlags = valueFlagNames(nodes).map(fishQuote).join(" ");
    const lines: string[] = [];
    for (const binary of BINARIES) {
        lines.push(`complete -c ${binary} -f`);
        for (const node of nodes) {
            const at = `-n ${fishQuote(`__clk115_at ${fishQuote(node.path)}`)}`;
            for (const sub of node.subcommands) {
                lines.push(
                    `complete -c ${binary} ${at} -a ${fishQuote(sub.name)} -d ${fishQuote(sub.description)}`,
                );
            }
            if (node.argumentValues.length > 0) {
                lines.push(`complete -c ${binary} ${at} -a ${fishQuote(node.argumentValues.join(" "))}`);
            }
            // Root flags are global: register them once, unconditionally.
            for (const flag of node.flags) {
                const condition = node === root ? "" : `${at} `;
                if (node !== root && root.flags.some((global) => global.names[0] === flag.names[0])) {
                    continue;
                }
                lines.push(`complete -c ${binary} ${condition}${fishFlag(flag)}`);
            }
        }
    }
    return `# fish completion for clk115 / clockify115.
# Generated by @apet97/clockify-cli-115 from its command tree.
function __clk115_path
    set -l tokens (commandline -opc)
    set -e tokens[1]
    set -l cmdpath
    set -l skip 0
    for token in $tokens
        if test $skip -eq 1
            set skip 0
            continue
        end
        if contains -- $token ${valueFlags}
            set skip 1
            continue
        end
        if string match -q -- '-*' $token
            continue
        end
        set -l candidate (string join ' ' $cmdpath $token)
        if contains -- "$candidate" ${paths.join(" ")}
            set cmdpath $cmdpath $token
        end
    end
    string join ' ' $cmdpath
end
function __clk115_at
    set -l current (__clk115_path)
    test "$current" = "$argv[1]"
end
${lines.join("\n")}
`;
}

function fishFlag(flag: CompletionFlag): string {
    const parts: string[] = [];
    for (const name of flag.names) {
        parts.push(name.startsWith("--") ? `-l ${name.slice(2)}` : `-s ${name.slice(1)}`);
    }
    if (flag.values.length > 0) {
        parts.push(`-x -a ${fishQuote(flag.values.join(" "))}`);
    } else if (flag.takesValue) {
        parts.push("-r");
    }
    if (flag.description) parts.push(`-d ${fishQuote(flag.description)}`);
    return parts.join(" ");
}
