import { projectEvidence } from "../../testkit/cassettes.mjs";
import { projection, project, unretained } from "../twin/projection.mjs";
import { isBinary } from "../twin/score.mjs";

// Latest key-set expansion. Earlier retained values can be positive evidence,
// but missing keys then tell us nothing about the original response.
export const recorderChange=Date.parse("2026-12-14T12:45:16Z");
// projectEvidence pads each synthetic ordinal to 24 decimal digits.
export const masked=value=>typeof value==="string" &&
    (value==="redacted" || value==="Example" || /^\d{24}$/.test(value));
// projectEvidence replaces every non-array under these keys with null.
// Only key presence survives that projection.
export const customList=key=>key==="customFields" || key==="customFieldValues";
// elevation-templates retains entries only when it is an empty array.
// Unlike projectsAndTasks, the ordinary recorder does not keep this key.
export const emptyEntriesOnly=(view,key)=>view.mode.extend && key==="entries";
// The optional audit group used to recognise an expanded workspace
// in replay need not exist for the writer to have transformed settings.
const settingsPath=(view,path)=>path[0]==="workspaceSettings" &&
    (view.mode.fullWorkspace || view.mode.operationId==="getWorkspaceInfo");
// workspaceProjection uses this marker for invalid settings of several
// kinds, including null. In ordinary fields it represents masked text.
export const redactedSetting=(view,path,value)=>value==="redacted" &&
    settingsPath(view,path);
// orderedSettings sorts these string lists. Identical elements cannot
// have had a distinguishable order, and sorting never affects cardinality.
export function lostOrder(view,path,value) {
    if(!settingsPath(view,path))return false;
    const sorted=path.length===2 && ["workingDays","adminOnlyPages"].includes(path[1]) ||
        path.length===3 && ["approvalSettings","expenseApprovalSettings"].includes(path[1]) && path[2]==="approvalRoles";
    return sorted && value.every(v=>typeof v==="string") && new Set(value).size>1;
}

export function retained({record,run,row}) {
    const status=row.status, ok=status>=200 && status<300;
    const mode=projection(record,row,run.settings);
    // A member can inherit the owner's profile. The recorder expands
    // settings only when this reply has forceProjects (elevation.mjs).
    mode.unretained=unretained(run.recordedAt,mode.reports);
    if(mode.fullWorkspace)mode.fullWorkspace=Object.hasOwn(row.response?.workspaceSettings??{},"forceProjects");
    const requestBody=!row.request ? "not-retained" : mode.uncited || mode.rewritten ? "probe"
        : Object.hasOwn(row.request,"body") ? "retained" : "omitted";
    const responseBody=status==null?"no-http":status===204?"empty":ok&&row.response==null&&isBinary(row.operationId)?"binary":
        ok&&(mode.withhold||mode.amounts||mode.order||mode.list)?"probe":
        row.response==null?"not-retained":"retained";
    return {mode,status,requestBody,responseBody,current:Date.parse(run.recordedAt)>=recorderChange};
}

// A single list reply can establish coverage only from page one to the
// final page. Like the SDK iterator, distrust a reply over the requested size.
export function completeSinglePage(row) {
    const query=row.request?.query;
    if(!query || row.lastPage!==true || !Array.isArray(row.response))return false;
    if(Object.hasOwn(query,"page") && query.page!=="1")return false;
    if(!Object.hasOwn(query,"page-size"))return true;
    const size=query["page-size"];
    return typeof size==="string" && /^[1-9]\d*$/.test(size) &&
        Number.isSafeInteger(Number(size)) && row.response.length<=Number(size);
}

// Project a synthetic key through the very same path as the measured reply.
// Using only the key's name would fail for nested filtered objects, arrays
// of custom fields, workspace extensions and probe-specific summaries.
function keeps({mode,status},side,path) {
    if(path.some(key=>mode.unretained?.has(key)))return false;
    const recorder=projectEvidence("000000000000000000000001",{reports:mode.reports,testWorkspace:mode.testWorkspace});
    if(side==="query") return path.length===1 && Object.hasOwn(recorder.query([[path[0],"true"]]),path[0]);
    const sample=path.reduceRight((v,k)=>typeof k==="number"?[v]:{[k]:v},true);
    if(mode.fullWorkspace && sample.workspaceSettings && typeof sample.workspaceSettings==="object") {
        sample.workspaceSettings.forceProjects=false;
    }
    let value=side==="response"?project(sample,status,mode).body:recorder.clean(sample);
    for(const key of path) {
        const k=typeof key==="number"?0:key;
        if(!value || typeof value!=="object" || !Object.hasOwn(value,k))return false;
        value=value[k];
    }
    return true;
}

export function absence(view,side,path,parent) {
    if(!view.current || !path.length || !parent || typeof parent!=="object" || Array.isArray(parent) ||
        Object.hasOwn(parent,path.at(-1)))return false;
    if(side==="response") {
        if(emptyEntriesOnly(view,path.at(-1)))return false;
        // Error replies keep only a numeric code. Its absence never proves
        // that the original payload lacked a key.
        if(view.status<200 || view.status>=300)return false;
        if(view.responseBody!=="retained" || view.mode.list || view.mode.withhold || view.mode.amounts || view.mode.order)return false;
    } else {
        if(!["body","query"].includes(side) || view.mode.uncited || view.mode.rewritten || view.requestBody==="not-retained")return false;
        if(side==="body" && view.requestBody!=="retained")return false;
    }
    return keeps(view,side,path);
}
