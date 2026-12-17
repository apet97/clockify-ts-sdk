import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const SOURCE = `
    import { collectClassifiedLeaves } from "./cli/src/commands/leaf-command.ts";
    import { buildProgram } from "./cli/src/index.ts";

    const program = buildProgram();
    const flags = ({ options }) => options.map(({ long, short }) => ({ long, short }));
    const leaves = collectClassifiedLeaves(program).map(({ command, path, risk }) => ({
        path: path.join(" "),
        risk,
        flags: flags(command),
        hasExamples: command.listenerCount("afterHelp") > 0,
    }));
    console.log(JSON.stringify({ globalFlags: flags(program), leaves }));
`;

export const withoutCredentials = { ...process.env, CLOCKIFY_API_KEY: "", CLOCKIFY_WORKSPACE_ID: "" };

/** Reads the global flags and the classified leaves of the CLI program. tsx runs the sources, so the gates need no CLI build. */
export function inspectCli() {
    const { status, stdout, stderr } = spawnSync(
        process.execPath,
        ["--import", "tsx", "--input-type=module", "--eval", SOURCE],
        { cwd: root, encoding: "utf8", env: withoutCredentials },
    );
    if (status !== 0) throw new Error(`The CLI program cannot be read: ${stderr}`);
    return JSON.parse(stdout);
}
