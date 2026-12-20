import {isDeepStrictEqual as equal} from "node:util";
import {dereference,quotation} from "./sources.mjs";

const pointer="/info/description";
const report={kind:"report",source:"docs/api-behavior.md#write-outcomes",date:"2026-12-20",
    detail:"A production Trial API-key probe on 2026-11-19 reported 429 and no entries found after 15 seconds; it was not registered. "+
        "On 2026-12-20 the developer workspace (ENTERPRISE, owner API key) drew no 429 from 400 concurrent marked creates "+
        "(about 63 a second, all stored) or 600 concurrent reads (213 in one second). No add-on observation."};
const addonReport={kind:"report",source:"docs/api-behavior.md#write-outcomes",date:"2026-12-20",
    detail:"On 2026-12-20 one add-on installation token in the developer workspace (ENTERPRISE) drew no 429: reads in one-second "+
        "stages up to 300 (at most 193 answered in one second), two bursts of 300 reads and 450 marked tag creates (150 dispatched "+
        "in 764 ms) were all answered 2xx and every create was stored (spec/evidence/recordings/addon-token.json). No add-on 429 observed."};
// Clockify's own rate-limit answer refuses a write before it is applied. The owner measured it in
// production (2026-11-18, repeated 2026-11-19); the decision of 2026-12-20 adopts it. No recording of
// it is checked in here, so the claim is owner-stated: its source is cited, not copied.
const refusal={kind:"report",source:"owner production measurement, app.clockify.me",date:"2026-11-19",
    detail:"app.clockify.me, Trial workspace, workspace API key. 300 creates at 50 a second gave 118 answers of 201 and 182 of 429 "+
        "with the body {\"message\":\"Too many requests!\",\"code\":429,...} and no Retry-After (2026-11-18); a listing 20 s later "+
        "held none of the 182. Repeated on 2026-11-19 with a complete window: 130 answers of 201 and 170 of 429; the listing 15 s "+
        "later held all 130 created entries and none of the 170 refused ones. The add-on token was not measured: its documented "+
        "message \"Too many requests\" is taken as the same refusal. A 429 with any other body is outside this claim."};
const parts={
    status:"The HTTP status for exceeding the limit",
    cause:"The reason for the response",
    code:"The numeric response code",
    message:"The message in the response",
    applied:"Whether a write changed stored state",
};

function limits(docs) {
    const description=dereference(docs.get("rest"),pointer);
    const header=description.match(/The rate limit for requests authenticated with the `X-Api-Key` header[^]*?are counted per workspace:/)?.[0];
    const range=description.split("### API Key Rate Limits\n")[1]?.split("### Add-on Rate Limits")[0];
    const addon=description.match(/Our REST API has a specific rate limit of (\d+) requests per second \(by addon on one workspace\) when\naccessed using X-Addon-Token\. Exceeding this limit will result in an error message with the description\n"([^"]+)"\./);
    if(!header || !range || !addon)throw new Error("Cannot resolve documented rate limits");
    const plans=new Map();
    for(const [quote,tags,n,period] of range.matchAll(/^\* (.+): (\d+) requests per (hour|second)$/gm)) {
        for(const [,plan] of tags.matchAll(/\*\*([A-Z]+)\*\*/g)) {
            if(plans.has(plan))throw new Error("Repeated plan in rate limits");
            plans.set(plan,{quote,limit:Number(n),seconds:period==="hour"?3600:1});
        }
    }
    if(plans.size!==6)throw new Error("Incomplete API-key rate limits");
    return {header,plans,addon};
}

export function rateClaims(docs) {
    const {header,plans,addon}=limits(docs),claims=[];
    function documented(base,value,...quotes) {
        const evidence=quotes.map(quote=>({kind:"document",source:"rest",pointer,quote}));
        for(const item of evidence)quotation(docs,item);
        claims.push({...base,label:"documented",value,evidence});
    }
    for(const [plan,{quote,limit,seconds}] of plans) {
        documented({id:"rate.apiKey."+plan,family:"errors",subject:"limit",context:{tokenType:"apiKey",plan},
            statement:"Workspace request limit for API keys on "+plan+"."},{limit,seconds,scope:"workspace"},header,quote);
    }
    documented({id:"rate.addon.limit",family:"errors",subject:"limit",context:{tokenType:"addon"},
        statement:"Request limit for one add-on in one workspace."},
        {limit:Number(addon[1]),seconds:1,scope:"addon-workspace"},addon[0]);
    for(const tokenType of ["apiKey","addon"])for(const [subject,title] of Object.entries(parts)) {
        const prefix="rate."+tokenType+".";
        const claim={id:prefix+subject,family:"errors",subject,context:{tokenType},statement:title+".",
            ...(subject==="status"?{}:{of:prefix+"status"})};
        if(tokenType==="addon" && subject==="cause")documented(claim,{cause:"rate-limited"},addon[0]);
        else if(tokenType==="addon" && subject==="message")documented(claim,{template:addon[2]},addon[0]);
        else if(subject==="applied")claims.push({...claim,
            statement:"Whether a write answered with Clockify's own rate-limit message changed stored state.",
            label:"owner-stated",value:{applied:"no"},evidence:[{...refusal}]});
        else claims.push({...claim,label:"unknown",evidence:[{...(tokenType==="addon"?addonReport:report)}],wanted:
            "Record this part of an unprovoked rate-limit response using this token type."});
    }
    return claims;
}

// Name the first difference, so a rejected claim says why the official text does not support it.
function rateMismatch(got,want) {
    const absent="the official "+pointer+" has no value at this pointer, so it stays unknown";
    if(got.label!==want.label) {
        return "labelled "+got.label+", but "+(want.label==="unknown"?absent:"the official "+pointer+" documents it");
    }
    if(!equal(got.value,want.value)) {
        return want.value===undefined?"carries the value "+JSON.stringify(got.value)+", but "+absent:
            "value "+JSON.stringify(got.value)+" differs from the documented "+JSON.stringify(want.value);
    }
    const key=[...new Set([...Object.keys(got),...Object.keys(want)])].find(k=>!equal(got[k],want[k]));
    return "field "+key+" differs from the one derived from the official "+pointer;
}

export function checkRates(claims,docs) {
    const actual=new Map(claims.filter(c=>c.id.startsWith("rate.")).map(c=>[c.id,c]));
    for(const claim of rateClaims(docs)) {
        const got=actual.get(claim.id);
        if(!got)throw new Error("Missing rate claim "+claim.id);
        if(!equal(got,claim))throw new Error("Unsupported rate claim "+claim.id+": "+rateMismatch(got,claim));
        actual.delete(claim.id);
    }
    if(actual.size)throw new Error("Unexpected rate claim "+actual.keys().next().value);
}
