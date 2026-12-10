import { lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { Command } from "commander";

import { UsageError } from "../failure.js";
import { resolveFlags } from "../flags.js";
import { fixedColumns, printObject, printRecords } from "../output.js";

import { rootProgram } from "./helpers.js";
import { leafCommand } from "./leaf-command.js";
import type { Registrar } from "./types.js";

const SKILLS = fileURLToPath(new URL("../../plugin/skills/", import.meta.url));

const skillNames = () => readdirSync(SKILLS).sort();

function readSkill(name: string): string {
    if (!skillNames().includes(name)) throw new UsageError(`Unknown skill "${name}". Provide one of: ${skillNames().join(", ")}.`);
    return readFileSync(path.join(SKILLS, name, "SKILL.md"), "utf8");
}

/** The files of a skill, relative to its directory: SKILL.md and the references it links to. */
function skillFiles(name: string): string[] {
    const root = path.join(SKILLS, name);
    return readdirSync(root, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)))
        .sort();
}

function installedText(file: string): string | undefined {
    try {
        for (const target of [path.dirname(file), file]) {
            if (lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) {
                throw new Error(`${target} is a symbolic link; remove it, or pass another --dir.`);
            }
        }
        return readFileSync(file, "utf8");
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw new UsageError(`Nothing was written. ${(err as Error).message}`);
    }
}

const description = (text: string) => /^description: (.*)$/m.exec(text)?.[1] ?? "";

export const registerSkillCommand: Registrar = (program) => {
    const skill = program.command("skill").description("Agent skills that come with this command line.");

    leafCommand(skill, "list", "read")
        .description("List the skills.")
        .addHelpText("after", "\nExamples:\n  $ clk115 skill list\n")
        .action(function (this: Command) {
            const output = fixedColumns(["name", "description"], resolveFlags(rootProgram(this)));
            printRecords(skillNames().map((name) => ({ name, description: description(readSkill(name)) })), output);
        });

    leafCommand(skill, "show <name>", "read")
        .description("Print a skill.")
        .addHelpText("after", "\nExamples:\n  $ clk115 skill show clockify-cli\n")
        .action(function (this: Command, name: string) {
            const output = fixedColumns(["name", "description", "text"], resolveFlags(rootProgram(this)));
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
            const output = fixedColumns(["name", "state", "file"], resolveFlags(rootProgram(this)));
            if (opts.personal && this.getOptionValueSource("dir") !== "default") throw new UsageError("Provide only one of --personal and --dir.");
            const root = opts.personal ? path.join(homedir(), ".claude", "skills") : opts.dir;
            const planned = (names.length > 0 ? names : skillNames()).map((name) => {
                readSkill(name);
                const files = skillFiles(name).map((relative) => {
                    const target = path.resolve(root, name, relative);
                    const text = readFileSync(path.join(SKILLS, name, relative), "utf8");
                    return { target, text, before: installedText(target) };
                });
                const state = files.every(({ before }) => before === undefined)
                    ? "created"
                    : files.every(({ before, text }) => before === text) ? "unchanged" : "replaced";
                return { name, file: path.resolve(root, name, "SKILL.md"), files, state };
            });
            const differing = planned.flatMap(({ files }) => files.filter(({ before, text }) => before !== undefined && before !== text));
            if (differing.length > 0 && !opts.force) {
                throw new UsageError(`Nothing was written. ${differing.map(({ target }) => target).join(", ")} differs; pass --force to replace it.`);
            }
            for (const { target, text, before } of planned.flatMap(({ files }) => files)) {
                if (before === text) continue;
                mkdirSync(path.dirname(target), { recursive: true });
                writeFileSync(target, text);
            }
            printRecords(planned.map(({ name, state, file }) => ({ name, state, file })), output);
        });
};
