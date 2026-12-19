// Reproduce the frozen wire fixture of the corrected spec at the migration
// base. The fixture pins one digest per route and facet, measured with the
// normalizer at a pinned commit. The current normalizer must reproduce the
// same facts, so a changed normalizer cannot silently move the baseline.
// Usage: node scripts/spec/migration/old-wire.mjs [--check]
import { readFileSync, rmSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT, parseSpec } from "../../official-openapi-report.mjs";
import { canonical } from "../schema.mjs";
import { wireForm } from "../wire-form.mjs";
import { CouldNotRun, blob, exportTree } from "./history.mjs";
import { isDirectInvocation, sha256Hex } from "../../live/live-evidence-attestation.mjs";
import frozen from "../../../spec/migration/fixtures.json" with { type: "json" };

const pin=frozen.oldWire;
const digest=value=>sha256Hex(canonical(value));

function routeDigests(form) {
    const inventory=Object.fromEntries([...form.operations].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>[k,v.wire]));
    const routes=Object.fromEntries(Object.entries(inventory).map(([key,wire])=>[key,{
        wire:digest(wire),facets:Object.fromEntries(Object.entries(wire).map(([k,v])=>[k,digest(v)])),
    }]));
    return {wire:digest(inventory),routes};
}

function fixtureText(doc,bytes,digests) {
    return JSON.stringify({source:pin.commit,normalizer:pin.normalizer,bytes:sha256Hex(bytes),wire:digests.wire,
        paths:Object.keys(doc.paths).length,operations:Object.keys(digests.routes).length,routes:digests.routes},null,2)+"\n";
}

export function loadFixture(path=resolve(ROOT,pin.file)) {
    const bytes=readFileSync(path);
    if (sha256Hex(bytes)!==pin.fileSha256) throw new Error("Frozen wire fixture "+pin.file+" was edited");
    const data=JSON.parse(bytes);
    if (data.wire!==pin.wireSha256 || data.source!==pin.commit || data.bytes!==pin.inputSha256) {
        throw new Error("Frozen wire fixture does not match its pin");
    }
    return data;
}

function baseDocument() {
    const bytes=blob(pin.commit,pin.input);
    if (sha256Hex(bytes)!==pin.inputSha256) throw new Error("Corrected input bytes changed at the pinned commit");
    return {bytes,doc:parseSpec(bytes.toString("utf8"),pin.input)};
}

// Load the normalizer of the pinned commit from an exported tree.
async function pinnedNormalizer(parent) {
    const {dir}=exportTree(pin.normalizer,ROOT,parent);
    try {
        symlinkSync(resolve(ROOT,"node_modules"),join(dir,"node_modules"),"dir");
        const at=file=>pathToFileURL(join(dir,file)).href;
        const [{wireForm:form},{parseSpec:parse}]=await Promise.all([import(at("scripts/spec/wire-form.mjs")),
            import(at("scripts/official-openapi-report.mjs"))]);
        return {wireForm:form,parseSpec:parse,cleanup:()=>rmSync(dir,{recursive:true,force:true})};
    } catch (error) {
        rmSync(dir,{recursive:true,force:true});
        throw error;
    }
}

export async function reproduce({normalizer=wireForm}={}) {
    const fixture=loadFixture();
    const stored=readFileSync(resolve(ROOT,pin.file),"utf8");
    const {bytes,doc}=baseDocument();
    const old=await pinnedNormalizer();
    try {
        const pinned=old.parseSpec(bytes.toString("utf8"),pin.input);
        const atPin=fixtureText(pinned,bytes,routeDigests(old.wireForm(pinned)));
        if (atPin!==stored) throw new Error("The pinned normalizer no longer reproduces "+pin.file);
    } finally {
        old.cleanup();
    }
    const now=routeDigests(normalizer(doc));
    const moved=Object.keys(fixture.routes).filter(k=>canonical(fixture.routes[k])!==canonical(now.routes[k]));
    if (moved.length || now.wire!==fixture.wire) {
        throw new Error("The current normalizer changes the frozen facts of "+moved.length+
            " routes, for example "+(moved[0]??"the inventory")+". Fix the normalizer or record a reviewed migration.");
    }
    return {wire:fixture.wire,routes:Object.keys(fixture.routes).length};
}

if (isDirectInvocation(process.argv[1], import.meta.filename)) {
    try {
        const result=await reproduce();
        console.log("Pinned and current normalizers reproduce wire "+result.wire+" over "+result.routes+" routes");
    } catch (error) {
        console.error("old-wire — "+error.message+(error instanceof CouldNotRun?" (could not run)":""));
        process.exitCode=error instanceof CouldNotRun?2:1;
    }
}
