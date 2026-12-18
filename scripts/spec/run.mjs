import { decideAll } from "./decisions.mjs";
import { sealedDecomposition } from "../model/recordings.mjs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { comparison,save } from "./decompose.mjs";
import { measure } from "./measure.mjs";
import { bindings } from "./bindings.mjs";
import sources from "../../spec/evidence/wire-sources.json" with {type:"json"};

export function report() {
    const result=measure(comparison());
    const evidence=bindings(result,sources);
    return {stage:"classified",...decideAll(result,evidence),sealed:sealedDecomposition()};
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
    const data=report();
    const rows=data.operations.reduce((n,item)=>n+item.coverage.rows,0);
    console.log(rows+" citable REST rows");
    console.log(data.counts,data.undecided+" undecided");
    save(data);
}
