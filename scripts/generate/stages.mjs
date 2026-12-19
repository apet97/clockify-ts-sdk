// The generation layers. A stage reads only declared layer-0 files and the
// in-memory outputs of strictly lower layers (`needs`). It never reads its
// own prior output or a sibling's, and it writes nothing: the pipeline
// validates the complete set before replacing any file.
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {LEDGER} from "./paths.mjs";

// Pools whose rows may decide a generated value. heldOut, other and
// synthetic records stay closed to every stage.
export const CITABLE_POOLS=Object.freeze(["derive","timing","interrupted","historical","supplemental","measured"]);

export function citableRecordings(root) {
    const {elevation,additional}=JSON.parse(readFileSync(join(root,LEDGER),"utf8"));
    return [...elevation.runs,...additional].filter(r=>CITABLE_POOLS.includes(r.pool)).map(r=>r.cassette).sort();
}

const model=["spec/model/model.schema.json","spec/model/policies.json","spec/model/shared.json",
    "spec/model/sources.json","spec/model/operations/","spec/model/resources/"];

const listings=["spec/evidence/cassettes/","spec/evidence/cassettes/elevation/","spec/evidence/recordings/",
    "spec/evidence/fixtures/","wrapper/tests/fixtures/webhook-events/"];

// Citable recordings and the pinned metadata that the recording loader reads.
function evidence(root) {
    return ["spec/model/model.schema.json","scripts/twin/baseline-inputs.json","spec/surface/operation-parity.json",
        LEDGER,"wrapper/internal/capability-settings.ts",...citableRecordings(root)];
}

// The policy check compares each caller anchor with its source line and the
// frozen pre-migration inventory. Those reads check; they supply no value.
function anchors(root) {
    const {policies}=JSON.parse(readFileSync(join(root,"spec/model/policies.json"),"utf8"));
    const files=policies.flatMap(p=>p.source.filter(s=>s.repo==="C").map(s=>s.file));
    // The policy module imports the frozen inventory; generation does not compare with it.
    return [...new Set(files)].sort().concat("spec/evidence/policy-baseline.json","spec/model/hand-kept.json");
}

// The capture the corrections are written for, and its registry.
function capture(root) {
    const registry=JSON.parse(readFileSync(join(root,"spec/official/captures.json"),"utf8"));
    const {capture:id}=JSON.parse(readFileSync(join(root,"spec/model/corrections.json"),"utf8"));
    const entry=registry.captures.find(c=>c.id===(id??registry.current));
    return ["spec/official/captures.json",...(entry?[entry.file.path]:[])];
}

export function stages(root) {
    return [
        {name:"sdk-spec",layer:1,module:"./stages/sdk-spec.mjs",needs:[],
            read:["spec/model/corrections.json","spec/model/sdk-names.json","spec/model/exemptions.json",
                "spec/model/sdk-refinements.json",...capture(root)],
            outputs:["spec/corrected/clockify.corrected.openapi.yaml"]},
        {name:"derived",layer:1,module:"./stages/derived.mjs",needs:[],code:["testkit/cassettes.mjs"],list:listings,
            read:evidence(root),outputs:["spec/model/derived/"]},
        {name:"bundle",layer:2,module:"./stages/bundle.mjs",needs:["derived"],code:["testkit/cassettes.mjs"],list:listings,
            read:[...new Set([...evidence(root),...model,"spec/official/clockify.official.openapi.yaml",
                "spec/corrected/local-spec-provenance.json","spec/evidence/wire-sources.json","spec/evidence/wire-counts.json",
                ...anchors(root)])],
            outputs:["spec/model/behavior-model.json"]},
        {name:"runtime",layer:3,module:"./stages/runtime.mjs",needs:["bundle"],read:[],
            outputs:["wrapper/generated/behavior-data.ts","wrapper/generated/behavior-policy.ts"]},
        {name:"twin",layer:3,module:"./stages/twin.mjs",needs:["bundle"],read:[],
            outputs:["testkit/emulator-behavior.generated.mjs"]},
        {name:"docs",layer:4,module:"./stages/docs.mjs",needs:["bundle"],read:["spec/model/templates/api-behavior.md.tmpl"],
            outputs:["docs/api-behavior.md"]},
    ];
}
