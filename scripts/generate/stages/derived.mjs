// Layer 1: claims computed from citable recordings only.
import {recordings} from "../../model/recordings.mjs";
import {derive} from "../../model/derive.mjs";
import {derivedText} from "../../model/files.mjs";
import {replyRecords} from "../../model/operations.mjs";
import {validate} from "../../model/schema.mjs";
import {documents} from "../../model/sources.mjs";
import catalog from "../../../spec/surface/operation-parity.json" with {type:"json"};

export function generate() {
    const routes=catalog.operations.map(({operationId,sdk})=>({operationId,action:sdk.slice(7)}));
    const {files}=derive(routes,recordings(),replyRecords(documents()));
    return new Map([...files].sort(([a],[b])=>a<b?-1:1).map(([id,data])=>
        ["spec/model/derived/"+id+".json",derivedText(id,validate("derived",data).claims)]));
}
