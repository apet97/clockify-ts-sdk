import { readFileSync } from "node:fs";

const read = (file: string): unknown => JSON.parse(readFileSync(new URL("../../" + file, import.meta.url), "utf8"));

/** Clockify's own OpenAPI document: the capture that spec/official/captures.json names as the current one. */
export function officialDocument<Document>(): Document {
    const { current, captures } = read("spec/official/captures.json") as { current: string; captures: { id: string; file: { path: string } }[] };
    return read(captures.find(({ id }) => id === current)!.file.path) as Document;
}
