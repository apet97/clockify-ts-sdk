import { isDeepStrictEqual } from "node:util";
import { absence, masked, customList, redactedSetting, lostOrder } from "../model/retained.mjs";
import { object, segment } from "./schema.mjs";

// Adjacent wire numbers can round to the same retained value outside
// the safe integer range. A strict ordering still separates them.
const wide=v=>typeof v==="number" && Math.abs(v)>Number.MAX_SAFE_INTEGER;
function unique(values) {
    const seen=new Set();
    let verdict=true;
    for(const v of values) {
        if(seen.has(v)) {
            if(!wide(v))return false;
            verdict=undefined;
        }
        seen.add(v);
    }
    return verdict;
}

function partialList(value,path) {
    return value.some(v=>v===undefined || masked(v) || Array.isArray(v) || object(v) || v===null && customList(path.at(-1)));
}

function calendarDate(v) {
    return /^\d{4}-\d\d-\d\d$/.test(v) && Number.isFinite(Date.parse(v)) &&
        new Date(v).toISOString().startsWith(v+"T");
}

// Use the same date-time language for wire checks and read-back evidence.
// Parse whole seconds only. Date would truncate a sub-millisecond difference.
export function instant(value) {
    if(typeof value!=="string")return;
    const parts=/^(\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)(?:\.(\d+))?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i.exec(value);
    if(!parts || !calendarDate(parts[1].slice(0,10)))return;
    const time=Date.parse(parts[1]+parts[3]);
    if(Number.isFinite(time))return time+"."+(parts[2]??"").replace(/0+$/,"");
}

function format(name,v) {
    switch(name) {
        case "int32": return Number.isInteger(v)&&v>=-(2**31)&&v<2**31;
        case "int64": return !Number.isInteger(v)?false:Number.isSafeInteger(v)?true:"unsafe-integer";
        case "double": case "float": return typeof v==="number";
        case "date": return calendarDate(v);
        case "date-time": return instant(v)!==undefined;
        case "uri": return typeof v==="string" && URL.canParse(v);
        case "email": return /^[^@\s]+@[^@\s]+$/.test(v)?true:"unconfirmed-email";
        case "byte": return typeof v==="string" && Buffer.from(v,"base64").toString("base64")===v;
        default: return "unsupported-format";
    }
}
function combination(key,options,value,ctx,stack) {
    const states=options.map(child=>inspectValue(child,value,ctx,()=>{},stack));
    if(key==="allOf")return states.includes(false)?false:states.includes(undefined)?undefined:true;
    if(key==="not")return states[0]===undefined?undefined:!states[0];
    const n=states.filter(x=>x===true).length;
    if(key==="anyOf" && n>0)return true;
    if(n>1)return false;
    return states.includes(undefined)?undefined:n===1;
}

// For each independent facet emit its normalized wire pointer, outcome and
// reason. The tri-state return is for oneOf, not and other nested constraints.
export function inspectValue(schema,value,ctx,visit,parents=[]) {
    const {view,side,path=[]}=ctx;
    let wire=ctx.wire??"";
    if(value===undefined) {
        visit(wire,"indeterminate","encoding");
        return;
    }
    if(side==="response" && redactedSetting(view,path,value)) {
        visit(wire,"indeterminate","projected-setting");
        return;
    }
    const nullableAt=wire, nullable=!!schema.nullable;
    if(schema.$cycle) {
        const index=parents.length-schema.$cycle;
        if(index<0)throw new Error("Unresolved schema cycle");
        // FeaturePlan.oneOf points back at FeaturePlan without consuming a
        // child value. It cannot decide that alternative. A child record or
        // array item, in contrast, can be checked against its ancestor.
        if(parents[index].depth===path.length)return undefined;
        ({schema,wire}=parents[index]);
        parents=parents.slice(0,index);
    }
    const stack=[...parents,{schema,wire,depth:path.length}];
    let result=true;
    const merge=outcome=>{
        if(outcome===false || result===true) result=outcome;
    };
    const check=(key,ok,reason=key,member)=>{
        const pointer=key==="nullable"?nullableAt:wire;
        visit(pointer+"/"+key,ok===undefined?"indeterminate":ok?"valid":"violation",reason,member);
        merge(ok);
    };
    const child=(node,v,key,edge)=>merge(inspectValue(node,v,
        {view,side,path:[...path,key],wire:wire+"/"+edge},visit,stack));
    for(const key of ["oneOf","allOf","anyOf","not"]) {
        if(schema[key]) {
            const outcome=combination(key,key==="not"?[schema.not]:schema[key],value,ctx,stack);
            check(key,outcome,outcome===undefined?"unresolved-alternative":key);
        }
    }
    if(value===null) {
        const custom=customList(path.at(-1)) || (typeof path.at(-1)==="number" && customList(path.at(-2)));
        if(custom)check("nullable",undefined,"projected-null");
        else if(schema.type || nullable)check("nullable",nullable);
        if(schema.enum)check("enum",custom?undefined:schema.enum.includes(null),custom?"projected-null":"enum");
        return result;
    }
    const type=Array.isArray(value)?"array":typeof value;
    // Type is one constraint. A fractional number can independently
    // violate an integer requirement and a numeric bound.
    const same=!schema.type || type===schema.type || schema.type==="integer" && Number.isInteger(value);
    if(schema.type==="integer" && wide(value))check("type",undefined,"unsafe-integer");
    else if(schema.type)check("type",same);
    // Last-Page was trimmed and lowercased before the recorder stored it.
    const normalized=side==="header" && (type==="string" || Array.isArray(value) && value.some(v=>typeof v==="string"));
    const lost=masked(value)?"masked":normalized?"normalized-header":undefined;
    const text=(key,fn)=>lost?check(key,undefined,lost):check(key,fn());
    if(schema.enum) {
        // Projection can discard an object member even if all surviving
        // members are unmasked. Only compare intact scalar lists.
        if(object(value) || Array.isArray(value) && (partialList(value,path) || side==="response" && lostOrder(view,path,value))) {
            check("enum",undefined,"incomplete-projection");
        } else if(lost)check("enum",undefined,lost);
        else {
            const match=schema.enum.some(v=>isDeepStrictEqual(value,v));
            if(match && (wide(value) || Array.isArray(value) && value.some(wide)))check("enum",undefined,"unsafe-integer");
            else check("enum",match);
        }
    }
    if(schema.format && same) {
        const outcome=lost??format(schema.format,value);
        if(typeof outcome==="string")check("format",undefined,outcome);
        else check("format",outcome);
    }
    if(type==="string") {
        if(schema.pattern!==undefined)text("pattern",()=>new RegExp(schema.pattern).test(value));
        if(schema.minLength!==undefined)text("minLength",()=>[...value].length>=schema.minLength);
        if(schema.maxLength!==undefined)text("maxLength",()=>[...value].length<=schema.maxLength);
    } else if(type==="number") {
        const bound=(key,limit,ok)=>wide(value) && value===limit?check(key,undefined,"unsafe-integer"):check(key,ok);
        if(schema.minimum!==undefined)bound("minimum",schema.minimum,schema.exclusiveMinimum?value>schema.minimum:value>=schema.minimum);
        if(schema.maximum!==undefined)bound("maximum",schema.maximum,schema.exclusiveMaximum?value<schema.maximum:value<=schema.maximum);
        // Changing only the flag has its own wire pointer. Values outside
        // even the inclusive interval are already excluded by the bound.
        if(schema.exclusiveMinimum && value>=schema.minimum)bound("exclusiveMinimum",schema.minimum,value>schema.minimum);
        if(schema.exclusiveMaximum && value<=schema.maximum)bound("exclusiveMaximum",schema.maximum,value<schema.maximum);
        if(schema.multipleOf!==undefined && wide(value))check("multipleOf",undefined,"unsafe-integer");
        else if(schema.multipleOf!==undefined) {
            const ratio=value/schema.multipleOf;
            check("multipleOf",Number.isSafeInteger(ratio)?true:
                Math.abs(ratio-Math.round(ratio))>Number.EPSILON*Math.abs(ratio)*2?false:undefined);
        }
    } else if(type==="array") {
        if(schema.minItems!==undefined)check("minItems",value.length>=schema.minItems);
        if(schema.maxItems!==undefined)check("maxItems",value.length<=schema.maxItems);
        if(schema.uniqueItems) {
            check("uniqueItems",partialList(value,path)?undefined:unique(value));
        }
        if(schema.items)value.forEach((v,i)=>child(schema.items,v,i,"items"));
    } else if(type==="object") {
        for(const name of schema.required??[]) {
            const prop=schema.properties?.[name];
            if(side==="response"?prop?.writeOnly:prop?.readOnly)continue;
            if(Object.hasOwn(value,name))check("required",true,"required",name);
            else if(absence(view,side,[...path,name],value))check("required",false,"missing-key",name);
            else check("required",undefined,"incomplete-projection",name);
        }
        const keys=Object.keys(value);
        if(schema.minProperties!==undefined)check("minProperties",keys.length>=schema.minProperties?true:undefined,
            keys.length>=schema.minProperties?"minProperties":"incomplete-projection");
        if(schema.maxProperties!==undefined)check("maxProperties",keys.length>schema.maxProperties?false:undefined,
            keys.length>schema.maxProperties?"maxProperties":"incomplete-projection");
        for(const key of keys) {
            if(schema.properties && Object.hasOwn(schema.properties,key)) {
                child(schema.properties[key],value[key],key,"properties/"+segment(key));
            } else if(schema.additionalProperties===false)check("additionalProperties",false,"unexpected-key",key);
            else if(object(schema.additionalProperties))child(schema.additionalProperties,value[key],key,"additionalProperties");
        }
    }
    return result;
}
