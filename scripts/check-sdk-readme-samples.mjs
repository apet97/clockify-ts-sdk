// Verify samples in the SDK README directly against the built package.
// Pipe a previous README with --stdin to compare the diagnostics.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const readme = new URL("../wrapper/README.md", import.meta.url);
const markdown = readFileSync(process.argv.includes("--stdin") ? 0 : readme, "utf8");
const examples = new Map();
const contextualSections = new Set(["Manual loop", "Custom fetch and proxies"]);
const seenSections = new Set();
const options = {
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    skipLibCheck: true,
    noEmit: true,
    types: ["node"],
};
const compiler = ts.createCompilerHost(options);
const originalRead = compiler.readFile;
compiler.readFile = (file) => examples.get(file) ?? originalRead(file);

function report(line, message) {
    console.error(`wrapper/README.md:${line}: ${message}`);
    process.exitCode = 1;
}

let blocks = 0;
for (const match of markdown.matchAll(/^```(typescript|ts|javascript)(?: [^\n]*)?\n([\s\S]*?)\n```/gm)) {
    const [, language, code] = match;
    const line = markdown.slice(0, match.index).split("\n").length;
    blocks++;
    if (language === "javascript") {
        const mode = code.includes("require(") && !code.includes("import ") ? "commonjs" : "module";
        const result = spawnSync(process.execPath, ["--check", "--input-type=" + mode], {
            input: code,
            encoding: "utf8",
        });
        if (result.status !== 0) report(line, result.stderr);
        continue;
    }
    const source = ts.createSourceFile("sample.ts", code, options.target, true);
    for (const diagnostic of source.parseDiagnostics) {
        report(line, ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"));
    }

    // Most snippets illustrate fragments of a larger application. Supply the
    // surrounding bindings for the manual pagination and proxy examples.
    const heading = [...markdown.slice(0, match.index).matchAll(/^#+ (.+)$/gm)].at(-1)?.[1];
    if (contextualSections.has(heading)) {
        seenSections.add(heading);
        const file = fileURLToPath(new URL(`../wrapper/readme-sample-${line}.ts`, import.meta.url));
        const bindings = heading === "Manual loop"
            ? "declare const client: ReturnType<typeof createClockifyClient>; declare function handle(value: unknown): void;"
            : "";
        examples.set(file, `import { createClockifyClient } from "clockify-sdk-ts-115";\n${bindings}\n${code}`);
    }
}
for (const section of contextualSections) {
    if (!seenSections.has(section)) report(1, `Missing TypeScript example in ${section}`);
}
const program = ts.createProgram([...examples.keys()], options, compiler);
for (const diagnostic of ts.getPreEmitDiagnostics(program)) {
    const line = diagnostic.file?.fileName.match(/readme-sample-(\d+)\.ts$/)?.[1] ?? 1;
    report(line, `TS${diagnostic.code} ${ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")}`);
}
if (!process.exitCode) console.log(`Parsed ${blocks} SDK README code blocks and type-checked ${examples.size} contextual examples.`);
