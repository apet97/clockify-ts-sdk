// Layer 3: the twin's tables: paging (first page and the largest admitted page
// size), the modeled error statuses and codes, the error matchers and the
// documented request quotas with their refusal messages.
import {BUNDLE,GENERATED_HEADER as HEADER} from "../paths.mjs";

function twinModule(bundle) {
    const policies=new Map(bundle.policies.policies.map(p=>[p.id,p]));
    const need=id=>{
        const p=policies.get(id);
        if(!p)throw new Error("twin needs policy "+id);
        return p.value;
    };
    // A page-size claim with a known value decides the operation; otherwise
    // the SDK's own paging policy applies and the rule stays unknown.
    const operations={};
    for(const {operation} of bundle.operations) {
        const claim=operation.claims.pageSize.find(c=>c.label!=="unknown" && !c.conflict && c.value && !("applicable" in c.value));
        if(!claim)continue;
        const {firstPage,largestAccepted,serverMax,defaultSize,aboveMax,lastPageHeader,refusal}=claim.value;
        operations[operation.action]={claim:claim.id,label:claim.label,
            ...(firstPage!==undefined?{firstPage}:{}),...(serverMax??largestAccepted)!==undefined?{maxPageSize:serverMax??largestAccepted}:{},
            ...(defaultSize!==undefined?{defaultSize}:{}),...(aboveMax?{aboveMax}:{}),...(lastPageHeader?{lastPageHeader}:{}),
            ...(refusal?{refusal}:{}),...(claim.value.sizeParam?{sizeParam:claim.value.sizeParam}:{})};
    }
    const paging={default:{firstPage:need("paging.start"),maxPageSize:need("paging.cap"),label:"unknown",
        policies:["paging.start","paging.cap"]},operations};
    const errors=bundle.shared.claims.filter(c=>c.family==="errors" && c.label!=="unknown" && !c.conflict &&
        c.value && Number.isInteger(c.value.status)).map(c=>({claim:c.id,label:c.label,status:c.value.status,
        ...(c.value.code!==undefined?{code:c.value.code}:{}),...(c.value.cause?{cause:c.value.cause}:{})}));
    const claims=new Map(bundle.shared.claims.map(c=>[c.id,c]));
    const quota=id=>{
        const c=claims.get(id);
        if(!c || c.label==="unknown" || c.conflict || !Number.isSafeInteger(c.value?.limit) || !Number.isSafeInteger(c.value?.seconds)) {
            throw new Error("twin needs a known quota claim "+id);
        }
        return {limit:c.value.limit,windowMs:c.value.seconds*1000,claim:c.id,label:c.label};
    };
    const matchers=need("errors.match");
    const message=(id,claim)=>{
        const m=matchers.find(x=>x.id===id);
        if(!m)throw new Error("twin needs matcher "+id);
        return {text:m.sample,claim,label:claims.get(claim)?.label ?? "unknown"};
    };
    // Observed API-key outcomes per operation, keyed by role, plan and the
    // entity facts the recording established. The twin answers a context the
    // strict admission cannot place from these when their statuses agree.
    const outcomes={};
    for(const {operation,derived} of bundle.operations) {
        const rows=[];
        for(const c of derived?.claims??[]) {
            if(c.subject!=="outcome" || c.label!=="observed" || !Number.isInteger(c.value?.status) || !c.context.role)continue;
            // An outcome of the developer workspace names no fact of its request: one refused weekly report of one day would
            // refuse every weekly report of the Enterprise plan. Without it the outcomes of the Trial plan answer.
            if((c.context.tokenType??"apiKey")!=="apiKey" || (c.context.environment??"production")!=="production" || c.context.settings)continue;
            rows.push([c.context.role,c.context.plan??null,c.context.state??{},c.value.status,c.value.code??null]);
        }
        rows.sort((a,b)=>JSON.stringify(a)<JSON.stringify(b)?-1:JSON.stringify(a)>JSON.stringify(b)?1:0);
        if(rows.length)outcomes[operation.action]=rows;
    }
    const plans=["FREE","TRIAL","BASIC","STANDARD","PRO","ENTERPRISE"];
    const rates={apiKey:Object.fromEntries(plans.map(p=>[p,quota("rate.apiKey."+p)])),addonToken:quota("rate.addon.limit"),
        messages:{apiKey:message("http.apiKey.limit","rate.apiKey.message"),addonToken:message("http.addon.limit","rate.addon.message")}};
    // The owner-stated redelivery window: no delivery after it, frequency inside it unknown.
    const window=claims.get("delivery.redelivery-window");
    if(!window || window.label==="unknown" || window.value?.rule!=="redelivery-window" || !Number.isSafeInteger(window.value.windowHours)) {
        throw new Error("twin needs the redelivery window claim delivery.redelivery-window");
    }
    // Owner-stated plan requirements on an operation's body, such as isPublic: true for a Free-plan project update.
    const planFields=[];
    for(const {operation} of bundle.operations) {
        for(const c of operation.claims.effect) {
            if(c.label==="unknown" || c.value?.rule!=="plan-requires-field")continue;
            planFields.push({action:operation.action,plan:c.value.plan,field:c.value.field,equals:c.value.equals,
                refusal:c.value.refusal,claim:c.id,label:c.label});
        }
    }
    planFields.sort((a,b)=>a.claim<b.claim?-1:1);
    const redelivery={windowMs:window.value.windowHours*3_600_000,afterWindow:window.value.afterWindow,
        frequency:window.value.frequency,claim:window.id,label:window.label};
    // Each table is marked pure, so a module that imports one table (report-rows reads PAGING) does not bundle the others.
    return HEADER+"\nconst deep = (value) => {\n    if (value && typeof value === \"object\") for (const item of Object.values(Object.freeze(value))) deep(item);\n    return value;\n};\n\n"+
        "export const PAGING = /* @__PURE__ */ deep("+JSON.stringify(paging,null,4)+");\n\n"+
        "/** PAGING.operations[\"reports.detailed\"].maxPageSize on its own, so report-rows does not bundle the PAGING table. */\n"+
        "export const DETAILED_REPORT_MAX_PAGE_SIZE = "+JSON.stringify(detailedMax(paging))+";\n\n"+
        "export const ERRORS = /* @__PURE__ */ deep("+JSON.stringify(errors,null,4)+");\n\n"+
        "export const MATCHERS = /* @__PURE__ */ deep("+JSON.stringify(matchers,null,4)+");\n\n"+
        "export const RATES = /* @__PURE__ */ deep("+JSON.stringify(rates,null,4)+");\n\n"+
        "export const REDELIVERY = /* @__PURE__ */ deep("+JSON.stringify(redelivery,null,4)+");\n\n"+
        "export const PLAN_FIELDS = /* @__PURE__ */ deep("+JSON.stringify(planFields,null,4)+");\n\n"+
        "// [role, plan, entity facts, status, code]\n"+
        "export const OUTCOMES = /* @__PURE__ */ deep({\n"+Object.keys(outcomes).sort().map(a=>"    "+JSON.stringify(a)+": [\n"+
            outcomes[a].map(r=>"        "+JSON.stringify(r)).join(",\n")+"\n    ]").join(",\n")+"\n});\n";
}

function detailedMax(paging) {
    const size=paging.operations?.["reports.detailed"]?.maxPageSize;
    if(!Number.isInteger(size))throw new Error("The twin has no measured maxPageSize for reports.detailed");
    return size;
}

export function generate({inputs}) {
    return new Map([["testkit/emulator-behavior.generated.mjs",twinModule(JSON.parse(inputs.get(BUNDLE)))]]);
}
