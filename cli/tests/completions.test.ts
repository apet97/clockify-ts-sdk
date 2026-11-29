import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { collectClassifiedLeaves } from "../src/commands/leaf-command.js";
import { COMPLETION_SHELLS, collectNodes, parseCompletionShell, renderCompletion } from "../src/completions.js";
import { buildProgram, main } from "../src/index.js";

const program = buildProgram();
const nodes = collectNodes(program);
const nodeAt = (path: string) => {
    const node = nodes.find((candidate) => candidate.path === path);
    if (node === undefined) throw new Error(`no completion node for ${JSON.stringify(path)}`);
    return node;
};

/** Only an absent executable is optional on a developer machine. */
function shellTest(shell: string, title: string, check: () => void): void {
    it(title, (context) => {
        const probe = spawnSync(shell, ["-c", "exit 0"], { encoding: "utf8" });
        const error = probe.error;
        if (error && "code" in error && error.code === "ENOENT" && process.env.CI === undefined) {
            context.skip(`Completion shell ${shell} is not installed`);
        }
        expect(error, `Cannot run completion shell ${shell}: ${error?.message}`).toBeUndefined();
        expect(probe.status, probe.stderr).toBe(0);
        check();
    });
}

/** Run the generated bash function against a command line and return COMPREPLY. */
function bashComplete(shellPath: string, words: string[]): string[] {
    const script = [
        renderCompletion("bash", program),
        `COMP_WORDS=(${words.map((word) => `'${word}'`).join(" ")})`,
        `COMP_CWORD=${words.length - 1}`,
        "_clk115_completion",
        'printf "%s\\n" "${COMPREPLY[@]}"',
    ].join("\n");
    const result = spawnSync(shellPath, ["--noprofile", "--norc", "-c", script], {
        encoding: "utf8",
    });
    expect(result.error).toBeUndefined();
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    return result.stdout.split("\n").filter((line) => line !== "");
}

describe("shell completions", () => {
    it("renders zsh completion for both binaries", () => {
        const script = renderCompletion("zsh", program);
        expect(script.startsWith("#compdef clk115 clockify115\n")).toBe(true);
        expect(script).toContain("compdef _clk115 clk115");
        expect(script).toContain("compdef _clk115 clockify115");
        expect(script).toContain("completion");
        expect(script).toContain("doctor");
    });

    it("renders bash completion for both binaries", () => {
        const script = renderCompletion("bash", program);
        expect(script).toContain("-F _clk115_completion clk115");
        expect(script).toContain("-F _clk115_completion clockify115");
    });

    it("renders fish completion for both binaries", () => {
        const script = renderCompletion("fish", program);
        expect(script).toContain("complete -c clk115 -n '__clk115_at \\'\\'' -a 'status'");
        expect(script).toContain("complete -c clockify115 -n '__clk115_at \\'\\'' -a 'completion'");
        // Subcommands and their flags are scoped to the command path.
        expect(script).toContain("-n '__clk115_at \\'entries\\'' -a 'list'");
        expect(script).toContain("-n '__clk115_at \\'entries list\\'' -l limit -r");
        // Global flags are unconditional and carry their value set.
        expect(script).toContain("complete -c clk115 -l output -x -a 'table json ndjson'");
    });

    it("completes the expense cursor and metadata flags", () => {
        expect(nodeAt("expenses list").flags).toContainEqual(expect.objectContaining({
            names: ["--offset"], takesValue: true,
        }));
        expect(nodeAt("expenses list").flags).toContainEqual(expect.objectContaining({
            names: ["--with-meta"], takesValue: false,
        }));
    });

    it("defaults to zsh and rejects unknown shells", () => {
        expect(parseCompletionShell(undefined)).toBe("zsh");
        expect(parseCompletionShell("BASH")).toBe("bash");
        expect(() => parseCompletionShell("powershell")).toThrow(/zsh, bash, fish/);
    });

    it("exits 2 for an unknown shell, like every other bad argument", async () => {
        expect(await main(["node", "clk115", "--json", "completion", "powershell"])).toBe(2);
    });

    it("completes every top-level group documented in docs/cli-commands.json", () => {
        // Read-only contract: never edit the generated json from a test.
        const docsPath = fileURLToPath(new URL("../../docs/cli-commands.json", import.meta.url));
        const doc = JSON.parse(readFileSync(docsPath, "utf8")) as {
            commands: { command: string }[];
        };
        // Each command string is "clk115 <group> …"; the documented top-level
        // groups are the second token (skipping flag-only entries like
        // `clk115 --version`).
        const documentedGroups = new Set<string>();
        for (const { command } of doc.commands) {
            const group = command.trim().split(/\s+/)[1];
            if (group && !group.startsWith("-")) documentedGroups.add(group);
        }
        const completed = new Set(nodeAt("").subcommands.map((sub) => sub.name));
        const missing = [...documentedGroups].filter((group) => !completed.has(group));
        expect(missing).toEqual([]);
        expect(completed.has("help")).toBe(true);
    });

    it("derives a node for every real leaf, with every flag that leaf registers", () => {
        // The generator has no command list of its own: this fails if a leaf
        // or one of its flags is ever dropped between the tree and the script.
        const leaves = collectClassifiedLeaves(program);
        expect(leaves.length).toBeGreaterThan(60);
        for (const { command, path } of leaves) {
            const node = nodeAt(path.join(" "));
            const offered = new Set(node.flags.flatMap((flag) => flag.names));
            for (const option of command.options) {
                if (option.long) expect(offered.has(option.long), `${node.path} ${option.long}`).toBe(true);
                if (option.short) expect(offered.has(option.short), `${node.path} ${option.short}`).toBe(true);
            }
            expect(offered.has("--help")).toBe(true);
        }
    });

    it("marks value-taking flags and carries closed value sets", () => {
        const flag = (path: string, name: string) => {
            const found = nodeAt(path).flags.find((candidate) => candidate.names.includes(name));
            if (found === undefined) throw new Error(`${path} has no ${name}`);
            return found;
        };
        expect(flag("", "--json").takesValue).toBe(false);
        expect(flag("", "--workspace").takesValue).toBe(true);
        expect(flag("", "--output").values).toEqual(["table", "json", "ndjson"]);
        expect(flag("", "--region").values).toContain("eu");
        for (const path of ["entries list", "reports summary", "shared-reports view", "invoices create"]) {
            expect(flag(path, "--time-view-mode").values, path).toEqual(["TIME_SENSITIVE_VIEW", "AGGREGATED_TIME_VIEW"]);
        }
        expect(flag("start", "-p").names).toEqual(["--project", "-p"]);
        expect(nodeAt("completion").argumentValues).toEqual(["zsh", "bash", "fish"]);
    });

    it("gives every flag spelling one meaning across the whole tree", () => {
        // The bash/zsh/fish path walk and value tables are keyed by flag name,
        // not by command: a spelling that takes a value on one command but is
        // boolean (or has other choices) on another would mis-complete there.
        const meaning = new Map<string, string>();
        for (const node of nodes) {
            for (const flag of node.flags) {
                const shape = `${flag.takesValue}|${flag.values.join(",")}`;
                for (const name of flag.names) {
                    const seen = meaning.get(name);
                    expect(seen ?? shape, `${node.path || "<root>"} ${name}`).toBe(shape);
                    meaning.set(name, shape);
                }
            }
        }
    });

    for (const shell of COMPLETION_SHELLS) {
        shellTest(shell, `parses quoted descriptions and command syntax in ${shell}`, () => {
            const script = renderCompletion(shell, program);
            const result = spawnSync(shell, ["-n"], { input: script, encoding: "utf8" });
            expect(result.error).toBeUndefined();
            expect(result.stderr, `${shell} -n`).toBe("");
            expect(result.status, `${shell} -n`).toBe(0);
        });
    }

    shellTest("fish", "completes entries subcommands by position in fish", () => {
        const result = spawnSync("fish", ["--no-config"], {
            input: renderCompletion("fish", program) + "\ncomplete -C 'clk115 entries '\n",
            encoding: "utf8",
        });
        expect(result.error).toBeUndefined();
        expect(result.stderr).toBe("");
        expect(result.status).toBe(0);
        const names = result.stdout.trim().split("\n").map((line) => line.split("\t")[0]);
        expect(names.sort()).toEqual(["delete", "get-many", "list"]);
    });

    shellTest("zsh", "completes by position in zsh without clobbering $PATH", () => {
        // Drive the real generated function with stubbed completion builtins.
        // `path` and `commands` are zsh special parameters; a generator that
        // used them as locals would empty $PATH inside the function, so the
        // stub proves an external command still resolves there.
        const complete = (words: string[]): string[] => {
            const script = [
                '_describe() { command -v env >/dev/null || print -r -- "PATH-CLOBBERED"; print -rl -- "${(@P)${@[-1]}}" }',
                'compadd() { shift; print -rl -- "$@" }',
                "_files() { print -r -- FILES }",
                "compdef() { : }",
                renderCompletion("zsh", program),
                `words=(${words.map((word) => `'${word}'`).join(" ")})`,
                `CURRENT=${words.length}`,
                "_clk115",
            ].join("\n");
            const result = spawnSync("zsh", ["-f", "-c", script], { encoding: "utf8" });
            expect(result.error).toBeUndefined();
            expect(result.stderr).toBe("");
            expect(result.status).toBe(0);
            return result.stdout.split("\n").filter((line) => line !== "");
        };
        const names = (lines: string[]) => lines.map((line) => line.split(":")[0]);

        const top = complete(["clk115", ""]);
        expect(top).not.toContain("PATH-CLOBBERED");
        expect(names(top)).toContain("entries");
        expect(top).toContain("doctor:Check local CLI configuration without contacting Clockify.");
        expect(names(complete(["clk115", "entries", ""])).sort()).toEqual([
            "delete",
            "get-many",
            "list",
        ]);
        expect(names(complete(["clk115", "entries", "list", "--"]))).toContain("--limit");
        expect(complete(["clk115", "--output", ""]).sort()).toEqual(["json", "ndjson", "table"]);
        expect(complete(["clk115", "reports", "weekly", "--time-view-mode", ""]).sort()).toEqual([
            "AGGREGATED_TIME_VIEW",
            "TIME_SENSITIVE_VIEW",
        ]);
        expect(complete(["clk115", "--workspace", ""])).toEqual(["FILES"]);
    });

    // /bin/bash is 3.2 on macOS, so this also proves the script needs no
    // bash-4 feature (associative arrays, `${var,,}`).
    for (const shellPath of ["bash", "/bin/bash"]) {
        shellTest(shellPath, `completes by position in ${shellPath}`, () => {
            // Top level: command groups, not flags.
            const top = bashComplete(shellPath, ["clk115", ""]);
            expect(top).toContain("entries");
            expect(top).toContain("shared-reports");
            expect(top).toContain("help");
            expect(top.some((word) => word.startsWith("-"))).toBe(false);

            // Inside a group: its subcommands only.
            expect(bashComplete(shellPath, ["clk115", "entries", ""]).sort()).toEqual([
                "delete",
                "get-many",
                "list",
            ]);

            // On a leaf: its own flags plus the global ones.
            const leafFlags = bashComplete(shellPath, ["clk115", "entries", "list", "--"]);
            expect(leafFlags).toContain("--limit");
            expect(leafFlags).toContain("--from");
            expect(leafFlags).toContain("--json");
            expect(leafFlags).not.toContain("--billable");

            // A global flag and its value before the command do not derail the walk.
            expect(
                bashComplete(shellPath, ["clk115", "--workspace", "entries", "tags", ""]).sort(),
            ).toEqual(["create", "delete", "get", "list", "update"]);

            // Closed value sets complete; open values fall through to the shell default.
            expect(bashComplete(shellPath, ["clk115", "--output", ""]).sort()).toEqual([
                "json",
                "ndjson",
                "table",
            ]);
            expect(bashComplete(shellPath, ["clk115", "--workspace", ""])).toEqual([]);
            expect(bashComplete(shellPath, ["clk115", "completion", ""]).sort()).toEqual([
                "bash",
                "fish",
                "zsh",
            ]);
            expect(bashComplete(shellPath, ["clk115", "ent"])).toEqual(["entries"]);
        });
    }
});
