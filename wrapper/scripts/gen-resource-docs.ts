import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const WRAPPER_ROOT = resolve(__dirname, "..");
const RESOURCES_DIR = join(WRAPPER_ROOT, "src/api/resources");
const TYPES_DIR = join(WRAPPER_ROOT, "src/api/types");
const REQUEST_LOOKAHEAD_LINES = 5;
const LONG_DESCRIPTION = 150;
// Descriptions that only repeat the field name.
const NO_INFORMATION = /^(Represents (an? )?[\w-]+( [\w-]+)? identifier across the system|Page (size|number))\.$/;
const outFlagIndex = process.argv.indexOf("--out");
const OUT_DIR = outFlagIndex === -1 ? join(WRAPPER_ROOT, "docs/resources") : resolve(process.argv[outFlagIndex + 1]!);

interface MethodEntry {
    name: string;
    requestType: string | undefined;
    jsDoc: string;
}

interface FieldEntry {
    name: string;
    type: string;
    required: boolean;
    description: string | undefined;
}

if (!existsSync(RESOURCES_DIR)) {
    console.error(`error: ${RESOURCES_DIR} not found. Did you forget to run 'npm run sync'?`);
    process.exit(1);
}

mkdirSync(OUT_DIR, { recursive: true });

const resources = readdirSync(RESOURCES_DIR).filter((d) =>
    statSync(join(RESOURCES_DIR, d)).isDirectory(),
);

const TYPES_URL = "https://apet97.github.io/clockify-ts-sdk/";
let totalMethods = 0;
const indexLines: string[] = [
    "# Resource reference\n",
    `One page per client resource (${resources.length}). \`wrapper/scripts/gen-resource-docs.ts\` writes these ` +
        `pages: do not edit them. [Full types](${TYPES_URL}).\n`,
    "| Resource | Methods |",
    "|---|---|",
];

for (const resource of resources) {
    const clientFile = join(RESOURCES_DIR, resource, "client/Client.ts");
    if (!existsSync(clientFile)) continue;

    const methods = parseMethods(readFileSync(clientFile, "utf8"));
    totalMethods += methods.length;

    const body: string[] = [];
    // A long description that several methods share appears once, under "Common fields".
    const requests = methods.map((m) => readRequest(resource, m.requestType));
    const seen = new Map<string, number>();
    for (const r of requests)
        for (const f of r.fields)
            if (f.description && f.description.length > LONG_DESCRIPTION)
                seen.set(`${f.name}\0${f.description}`, (seen.get(`${f.name}\0${f.description}`) ?? 0) + 1);
    const common = [...seen].filter(([, count]) => count > 1).map(([key]) => key);

    for (const [i, m] of methods.entries()) {
        body.push(`## \`${m.name}\``, "", ...methodText(m.jsDoc).flatMap((paragraph) => [paragraph, ""]));
        const example = extractExample(m.jsDoc);
        if (example) body.push("```typescript", example, "```", "");

        const { fields } = requests[i]!;
        if (fields.length === 0) continue;
        body.push(`\`${m.requestType}\`:`, "");
        for (const f of fields)
            body.push(fieldLine(f, common.includes(`${f.name}\0${f.description}`) ? "see [Common fields](#common-fields)" : f.description));
        body.push("");
    }

    if (common.length > 0) {
        body.push("## Common fields", "");
        for (const key of common) {
            const [name, description] = key.split("\0");
            body.push(`- \`${name}\`: ${description}`);
        }
        body.push("");
    }

    const types = nestedTypes(requests.flatMap((r) => r.fields));
    if (types.size > 0) {
        body.push("## Types", "");
        for (const [name, fields] of types) body.push(`### \`${name}\``, "", ...fields.map((f) => fieldLine(f, f.description)), "");
    }

    const count = `${methods.length} ${methods.length === 1 ? "method" : "methods"}`;
    const envelope = requests.some((r) => r.envelope)
        ? [
              "A request type with body fields also accepts them nested: the path and query fields, then `body: { ... }`.",
              "",
          ]
        : [];
    const page = [`# ${resource}`, "", `\`client.${resource}\`: ${count}. [Full types](${TYPES_URL}).`, "", ...envelope, ...body];
    writeFileSync(join(OUT_DIR, `${resource}.md`), page.join("\n").trimEnd() + "\n");
    indexLines.push(`| [${resource}](./${resource}.md) | ${methods.length} |`);
}

writeFileSync(join(OUT_DIR, "README.md"), indexLines.join("\n") + "\n");

console.log(
    `Generated docs for ${resources.length} resources (${totalMethods} methods total) into ${OUT_DIR}`,
);

function fieldLine(field: FieldEntry, description: string | undefined): string {
    return `- \`${field.name}\` (\`${field.type}\`, ${field.required ? "required" : "optional"})${description ? ` — ${description}` : ""}`;
}

/** The object types that the fields name, and those that these name. */
function nestedTypes(fields: FieldEntry[], found = new Map<string, FieldEntry[]>()): Map<string, FieldEntry[]> {
    for (const [, name] of fields.flatMap((f) => [...f.type.matchAll(/ClockifyApi\.(\w+)/g)])) {
        const file = join(TYPES_DIR, `${name}.ts`);
        if (found.has(name!) || !existsSync(file)) continue;
        const text = readFileSync(file, "utf8");
        if (!text.includes(`export interface ${name} {`)) continue;
        found.set(name!, parseFields(text, name!));
        nestedTypes(found.get(name!)!, found);
    }
    return found;
}

/** The fields of a method's request type. A union type is documented by its flat form. */
function readRequest(resource: string, requestType: string | undefined): { fields: FieldEntry[]; envelope: boolean } {
    const file = join(RESOURCES_DIR, resource, "client/requests", `${requestType}.ts`);
    if (requestType == null || !existsSync(file)) return { fields: [], envelope: false };
    const text = readFileSync(file, "utf8");
    const flat = `${requestType}Flattened`;
    const envelope = text.includes(`export interface ${flat} {`);
    const first = envelope ? flat : /^export interface (\w+)/m.exec(text)?.[1];
    return { fields: first ? parseFields(text, first) : [], envelope };
}

function parseMethods(text: string): MethodEntry[] {
    const out: MethodEntry[] = [];
    const lines = text.split("\n");
    let pendingJsDoc: string[] = [];
    let inJsDoc = false;

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!;

        if (line.trim().startsWith("/**")) {
            inJsDoc = true;
            pendingJsDoc = [line];
            if (line.includes("*/")) inJsDoc = false;
            continue;
        }
        if (inJsDoc) {
            pendingJsDoc.push(line);
            if (line.includes("*/")) inJsDoc = false;
            continue;
        }

        const m = line.match(/^\s{4}public (?:async )?(\w+)\(/);
        if (m && !m[1]!.startsWith("__")) {
            const name = m[1]!;
            let requestType: string | undefined;
            for (let j = i + 1; j < Math.min(i + REQUEST_LOOKAHEAD_LINES, lines.length); j++) {
                const reqMatch = lines[j]!.match(/request: ClockifyApi\.([A-Z]\w+)/);
                if (reqMatch) {
                    requestType = reqMatch[1]!;
                    break;
                }
            }
            out.push({ name, requestType, jsDoc: pendingJsDoc.join("\n") });
            pendingJsDoc = [];
        } else if (line.trim().length > 0 && pendingJsDoc.length > 0) {
            pendingJsDoc = [];
        }
    }
    return out;
}

function parseFields(text: string, interfaceName: string): FieldEntry[] {
    const out: FieldEntry[] = [];
    const start = text.indexOf(`export interface ${interfaceName} {`);
    const block = text.slice(start, text.indexOf("\n}", start));
    let pendingComment: string | undefined;
    let openComment: string[] | undefined;

    for (const line of block.split("\n").slice(1)) {
        if (openComment || line.trim().startsWith("/**")) {
            (openComment ??= []).push(line.replace(/^\s*(\/\*\*|\*(?!\/))?/, "").replace(/\*\/\s*$/, "").trim());
            if (line.includes("*/")) {
                pendingComment = describe(openComment.join(" ").replace(/\s+/g, " ").trim());
                openComment = undefined;
            }
            continue;
        }

        const fieldMatch = line.match(/^\s+("[^"]+"|[a-zA-Z]\w*)(\?)?:\s*(.+?);\s*$/);
        if (fieldMatch) {
            const rawName = fieldMatch[1]!;
            const name = rawName.startsWith('"') ? rawName.slice(1, -1) : rawName;
            const required = fieldMatch[2] !== "?";
            out.push({ name, type: fieldMatch[3]!, required, description: pendingComment });
            pendingComment = undefined;
        } else if (line.trim().length > 0 && !line.trim().startsWith("//")) {
            pendingComment = undefined;
        }
    }
    return out;
}

/** Drops the sentences about the SDK generator and the descriptions that say nothing. */
function describe(comment: string): string | undefined {
    const text = comment
        .split(/(?<=\.) (?=[A-Z])/)
        .filter((sentence) => !/GOCLMCP|ensure_path_parameters/.test(sentence))
        .join(" ");
    return text === "" || NO_INFORMATION.test(text) ? undefined : text;
}

/** The paragraphs of a method comment before its tags. */
function methodText(jsDoc: string): string[] {
    const text = jsDoc
        .split("\n")
        .map((line) => line.replace(/^\s*(\/\*\*|\*\/|\*)\s?/, "").trimEnd())
        .join("\n");
    return text
        .split(/^@/m)[0]!
        .split(/\n\s*\n/)
        .map((paragraph) => paragraph.trim())
        .filter(Boolean);
}

function extractExample(jsDoc: string): string | null {
    const lines = jsDoc.split("\n");
    const exampleStart = lines.findIndex((l) => l.includes("@example"));
    if (exampleStart === -1) return null;
    const body: string[] = [];
    for (let i = exampleStart + 1; i < lines.length; i++) {
        const stripped = lines[i]!.replace(/^\s*\*\s?/, "");
        if (stripped.trim() === "/" || stripped.trim() === "") {
            if (body.length > 0) break;
            continue;
        }
        body.push(stripped);
    }
    return body.join("\n").trimEnd() || null;
}
