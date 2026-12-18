import { inspectValue } from "./value.mjs";
import { segment } from "./schema.mjs";
import { absence, masked } from "../model/retained.mjs";

// URL parameter values are decoded text.
function scalar(schema,value) {
    if(!schema?.type || ["object","array"].includes(schema.type))return undefined;
    if(typeof value!=="string")return value;
    if(masked(value) && schema?.type!=="string")return undefined;
    if(schema.type==="boolean")return /^(true|false)$/.test(value)?value==="true":undefined;
    if(schema.type==="integer" || schema.type==="number") {
        // Exact decimal integers, or JSON number spelling for real-valued
        // parameters. Other URL spellings have no unambiguous decoded type.
        const grammar=schema.type==="integer"?/^-?(0|[1-9]\d*)$/:/^-?(0|[1-9]\d*)(\.\d+)?([Ee][-+]?\d+)?$/;
        if(!grammar.test(value))return undefined;
        const number=Number(value);
        return Number.isFinite(number)&&Math.abs(number)<=Number.MAX_SAFE_INTEGER?number:undefined;
    }
    return value;
}
function deserialize(p,value) {
    if(!p.schema?.type || p.schema.type==="object" || ["label","matrix","deepObject"].includes(p.style))return undefined;
    if(p.schema.type!=="array")return Array.isArray(value)?undefined:scalar(p.schema,value);
    let items;
    if(p.style!=="simple" && p.explode!==false)items=Array.isArray(value)?value:[value];
    else {
        const delimiter={form:",",simple:",",spaceDelimited:" ",pipeDelimited:"|"}[p.style];
        if(!delimiter || typeof value!=="string" || masked(value))return undefined;
        items=value.split(delimiter);
    }
    if(!p.schema.items?.type || ["array","object"].includes(p.schema.items.type))return;
    // Keep each position even when an individual spelling is ambiguous.
    return items.map(v=>scalar(p.schema.items,v));
}

export function jsonMedia(node,requestOperation) {
    // scopedRequestBody can convert multipart fields to numbers and
    // booleans for these two writes. The recording lacks Content-Type.
    if(requestOperation==="createExpense" || requestOperation==="updateExpense")return;
    const types=Object.keys(node?.content??{});
    // No recorded Content-Type. Only a single compatible schema can be checked.
    const candidates=types.filter(key=>/^(application\/(.+\+)?json|\*\/\*)$/.test(key));
    return candidates.length===1?candidates[0]:undefined;
}

function body(node,data,reason,view,side,wire,emit,requestOperation) {
    if(reason!=="retained")return emit(wire,"indeterminate",reason);
    const key=jsonMedia(node,requestOperation);
    if(!key)return emit(wire,"indeterminate",Object.keys(node?.content??{}).length?"media-type":"no-schema");
    const location=wire+"/content/"+segment(key)+"/schema";
    const schema=node.content[key].schema;
    if(!schema)return emit(location,"indeterminate","no-schema");
    inspectValue(schema,data,{view,side,wire:location},emit);
}

function request(wire,row,view,emit) {
    const req=row.request;
    if(!req || view.mode.uncited || view.mode.rewritten)return emit("/request","indeterminate",
        !req?"not-retained":view.mode.uncited?"uncited":"rewritten");
    if(wire.security?.length) {
        const header={apiKey:"x-api-key",addon:"x-addon-token"}[row.tokenType];
        const known=wire.security.some(alternative=>alternative.every(([where,name])=>where==="header"&&name===header));
        emit("/security",known?"valid":"indeterminate","credentials");
    }
    const slots=row.path.split("/").flatMap((part,index)=>part.startsWith("{")?[req.path.split("/")[index]]:[]);
    for(const [key,p] of Object.entries(wire.parameters)) {
        const at="/parameters/"+segment(key),where=key.split(":")[0],name=key.slice(where.length+1);
        if(where!=="query" && where!=="path") {
            emit(at,"indeterminate","not-retained");
            continue;
        }
        const raw=where==="query"?(req.query && Object.hasOwn(req.query,name)?req.query[name]:undefined):slots[Number(name)];
        // A form object may be encoded entirely as independent keys.
        // The recorder cannot reconstruct that property set reliably.
        if(where==="query" && (p.style==="deepObject" || p.schema && p.style==="form" &&
            p.explode!==false && (!p.schema.type || p.schema.type==="object"))) {
            emit(at+"/required","indeterminate","encoding");
            emit(at,"indeterminate","encoding");
            continue;
        }
        if(raw===undefined) {
            if(p.required) {
                const missing=where==="query" && absence(view,"query",[name],req.query);
                emit(at+"/required",missing?"violation":"indeterminate",missing?"missing-key":"incomplete-projection");
            }
            continue;
        }
        emit(at+"/required","valid","present");
        const value=deserialize(p,raw);
        if(value===undefined)emit(at,"indeterminate","encoding");
        else inspectValue(p.schema,value,{view,side:where,wire:at+"/schema"},emit);
    }
    if(!wire.requestBody) {
        if(view.requestBody!=="omitted")emit("/requestBody","indeterminate","no-schema");
        return;
    }
    if(view.requestBody==="omitted") {
        emit("/requestBody/required",wire.requestBody?.required&&!view.current?"indeterminate":
            wire.requestBody?.required?"violation":"valid","omitted");
    } else {
        if(view.requestBody==="retained")emit("/requestBody/required","valid","present");
        body(wire.requestBody,req.body,view.requestBody,view,"body","/requestBody",emit,row.operationId);
    }
}

export function responseKey(wire,status) {
    return [String(status),String(status)[0]+"XX","default"].find(k=>Object.hasOwn(wire.responses,k));
}

export function inspectWire(wire,row,view,emit) {
    if(row.status==null)return emit("/responses","indeterminate","no-http");
    if(row.status>=200 && row.status<300)request(wire,row,view,emit);
    const status=responseKey(wire,row.status);
    if(!status)return emit("/responses/"+row.status,"violation","status");
    const response=wire.responses[status],at="/responses/"+status;
    emit(at+"/status","valid","status");
    for(const [key,p] of Object.entries(response.headers??{})) {
        const wire=at+"/headers/"+segment(key);
        if(key!=="last-page" || typeof row.lastPage!=="boolean") {
            emit(wire,"indeterminate","not-retained");
            if(p.required)emit(wire+"/required","indeterminate","not-retained");
        } else {
            emit(wire+"/required","valid","present");
            const value=deserialize(p,String(row.lastPage));
            if(value===undefined)emit(wire,"indeterminate","encoding");
            else inspectValue(p.schema,value,{side:"header",wire:wire+"/schema",view},emit);
        }
    }
    if(view.responseBody==="empty" && !response.content)return;
    body(response,row.response,view.responseBody,view,"response",at,emit);
}
