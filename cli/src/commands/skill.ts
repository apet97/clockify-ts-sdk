import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { Command } from "commander";

import { UsageError } from "../failure.js";
import { resolveFlags } from "../flags.js";
import { printObject, printRecords, requireColumns } from "../output.js";

import { rootProgram } from "./helpers.js";
import { leafCommand } from "./leaf-command.js";
import type { Registrar } from "./types.js";

const SKILLS = fileURLToPath(new URL("../../plugin/skills/", import.meta.url));

const skillNames = () => readdirSync(SKILLS).sort();

function readSkill(name: string): string {
    if (!skillNames().includes(name)) throw new UsageError(`Unknown skill "${name}". Provide one of: ${skillNames().join(", ")}.`);
    return readFileSync(path.join(SKILLS, name, "SKILL.md"), "utf8");
}

const description = (text: string) => /^description: (.*)$/m.exec(text)?.[1] ?? "";

export const registerSkillCommand: Registrar = (program) => {
    const skill = program.command("skill").description("Agent skills that come with this command line.");

    leafCommand(skill, "list", "read")
        .description("List the skills.")
        .addHelpText("after", "\nExamples:\n  $ clk115 skill list\n")
        .action(function (this: Command) {
            const rows = skillNames().map((name) => ({ name, description: description(readSkill(name)) }));
            printRecords(rows, resolveFlags(rootProgram(this)));
        });

    leafCommand(skill, "show <name>", "read")
        .description("Print a skill.")
        .addHelpText("after", "\nExamples:\n  $ clk115 skill show clockify-cli\n")
        .action(function (this: Command, name: string) {
            const output = resolveFlags(rootProgram(this));
            const text = readSkill(name);
            if (output.mode === "table") process.stdout.write(text);
            else printObject({ name, description: description(text), text }, output);
        });

    leafCommand(skill, "install [names...]", "local")
        .description("Copy skills into a directory an agent reads. Without names, all of them.")
        .option("--dir <path>", "Target directory.", path.join(".claude", "skills"))
        .option("--personal", "Install for every project of yours, in ~/.claude/skills.", false)
        .option("--force", "Replace a skill that differs from the one that comes with this version.", false)
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 skill install\n" +
                "  $ clk115 skill install clockify-cli --personal\n" +
                "  $ clk115 skill install --dir .agents/skills --force\n",
        )
        .action(function (this: Command, names: string[], opts: { dir: string; personal: boolean; force: boolean }) {
            const output = resolveFlags(rootProgram(this));
            if (opts.personal && this.getOptionValueSource("dir") !== "default") throw new UsageError("Provide only one of --personal and --dir.");
            const root = opts.personal ? path.join(homedir(), ".claude", "skills") : opts.dir;
            requireColumns(["name", "state", "file"], output);
            const planned = (names.length > 0 ? names : skillNames()).map((name) => {
                const text = readSkill(name);
                const file = path.resolve(root, name, "SKILL.md");
                for (const target of [path.dirname(file), file]) {
                    if (lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) {
                        throw new UsageError(`Nothing was written. ${target} is a symbolic link; remove it, or pass another --dir.`);
                    }
                }
                const before = existsSync(file) ? readFileSync(file, "utf8") : undefined;
                return { name, text, file, state: before === undefined ? "created" : before === text ? "unchanged" : "replaced" };
            });
            const differing = planned.filter(({ state }) => state === "replaced");
            if (differing.length > 0 && !opts.force) {
                throw new UsageError(`Nothing was written. ${differing.map(({ file }) => file).join(", ")} differs; pass --force to replace it.`);
            }
            for (const { file, text, state } of planned) {
                if (state === "unchanged") continue;
                mkdirSync(path.dirname(file), { recursive: true });
                writeFileSync(file, text);
            }
            printRecords(planned.map(({ name, state, file }) => ({ name, state, file })), output);
        });
};
