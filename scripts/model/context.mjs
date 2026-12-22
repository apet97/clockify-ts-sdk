import { isDeepStrictEqual as equal } from "node:util";
import { settingValues } from "../lib/capability-settings.mjs";
import { retained,absence,masked,customList } from "./retained.mjs";
import { validate } from "./schema.mjs";

const named=new WeakMap();
export function settings({row,run}) {
    if(!Object.hasOwn(row,"settings"))return {};
    const profile=run.settings && Object.hasOwn(run.settings,row.settings) && run.settings[row.settings];
    if(!profile || typeof profile!=="object")throw new Error("Missing named workspace settings");
    if(!named.has(profile))named.set(profile,Object.freeze(settingValues(profile)));
    return named.get(profile);
}

export function contextOf({row,run,record}) {
    const context={};
    // callerTimeZone: the profile time zone of the calling user, on rows of a window recording.
    for(const k of ["role","plan","tokenType","environment","region","callerTimeZone"]) {
        if(Object.hasOwn(row,k))context[k]=row[k];
    }
    if(["derive","timing","interrupted","heldOut","other"].includes(record.pool)) {
        // Only the recordings of the developer workspace name their environment. The others are of the Trial workspace.
        const environment=run?.environment??"production";
        if(context.environment && context.environment!==environment)throw new Error("Recording environment disagrees with its rows");
        context.environment=environment;
    }
    if(row.setting && Object.keys(row.setting).length)context.settings=row.setting;
    if(row.entity && Object.keys(row.entity).length)context.state=row.entity;
    if(record.feature==="scopes")context.state={mode:row.mode};
    return context;
}

// A write cannot cite a baseline that contradicts its own state. On a
// task or entry, visibility and archive flags can refer to the parent.
export function conflictingBaseline(resource,prior,state) {
    if(!state)return false;
    if(["project","client","tag"].includes(resource) && typeof prior.archived==="boolean" &&
        typeof state.archived==="boolean" && state.archived!==prior.archived)return true;
    if(resource==="project" && typeof prior.public==="boolean" && state.visibility &&
        state.visibility!==(prior.public?"public":"private"))return true;
    return resource==="task" && typeof state.taskStatus==="string" && typeof prior.status==="string" &&
        !masked(prior.status) && state.taskStatus!==prior.status;
}

export function checkContext(context,names,obs) {
    validate("context",context);
    if(/"profile|profile(?![a-z])|[0-9a-f]{12,}|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/i.test(JSON.stringify(context)))throw new Error("Profile or identifier in context");
    if(!context.settings)return;
    const keys=Object.keys(context.settings);
    if(keys.some(key=>!names.has(key)))throw new Error("Unknown setting in context");
    const eligible=obs?Object.entries(settings(obs)).filter(([,v])=>v===null || typeof v!=="object").map(([k])=>k):[...names];
    if(eligible.length>1 && eligible.every(key=>Object.hasOwn(context.settings,key)))throw new Error("Entire settings vector");
}

// Patterns ask questions about retained request parts. Undefined is
// deliberately different from null. A negative existence test also
// needs proof the recorder would have kept the named field.
function matches(pattern,value,view,side,path,parent) {
    const exists=value!==undefined;
    if(value===null && customList(path.at(-1)))return pattern?.$exists===true;
    if(typeof pattern!=="object" || pattern===null)return !masked(value) && value===pattern;
    if(Object.hasOwn(pattern,"$exists")) {
        return pattern.$exists?exists:!exists && (path.length
            ? absence(view,side,path,parent) : side==="body" && view.current && view.requestBody==="omitted");
    }
    if(!exists)return false;
    if(Object.hasOwn(pattern,"$len"))return (Array.isArray(value) || typeof value==="string" && !masked(value))
        && value.length===pattern.$len;
    if(Object.hasOwn(pattern,"$type"))return pattern.$type===(Array.isArray(value)?"array":value===null?"null":typeof value);
    return !!value && typeof value==="object" && !Array.isArray(value) &&
        Object.entries(pattern).every(([key,p])=>matches(p,Object.hasOwn(value,key)?value[key]:undefined,
            view,side,[...path,key],value));
}

export function applies(context,observation) {
    const {row}=observation,seen=contextOf(observation);
    for(const [key,value] of Object.entries(context)) {
        if(key==="request") {
            if(!row.request)return false;
            const view=retained(observation);
            if(view.mode.uncited || view.mode.rewritten)return false;
            if(!Object.entries(value).every(([side,p])=>matches(p,row.request[side],view,side,[],undefined)))return false;
        } else if(key==="settings" || key==="state") {
            const actual=key==="settings"?settings(observation):seen.state??{};
            if(!Object.entries(value).every(([k,v])=>Object.hasOwn(actual,k) &&
                (key!=="settings" || !masked(actual[k])) && equal(v,actual[k])))return false;
        } else if(!Object.hasOwn(seen,key) || !equal(value,seen[key]))return false;
    }
    return true;
}
