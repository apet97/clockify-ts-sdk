import {isDeepStrictEqual as equal} from "node:util";
import {applies} from "./context.mjs";
import {cited,scanned} from "./measured.mjs";

// The time window of the entry list: the claims <list>.filter.start and <list>.filter.end. Each cites
// lists of a window recording (feature "windows"). A row names the caller's and the listed user's time
// zone, the two bounds as sent, the instants at which the seeded entries start and the entries returned.
// The value of a claim is one reading of its bound. The verifier works out, for every cited list, the
// entries that reading returns (the other bound is read as its own claim says) and compares them with
// the entries Clockify returned. It then tries every other reading: one that fits all the cited lists
// too means the lists do not decide the claim.
const READINGS={
    // Whose clock shows the bound's UTC digits: the caller's, the listed user's, or no one's (the instant as written).
    zone:["caller","listedUser","written"],
    // Whether an entry exactly on the bound is listed.
    bound:["inclusive","exclusive"],
    // The UTC offset for digits in an hour that a clock change skips or repeats.
    clockChange:["offset-before","offset-after"],
    // The instant of an entry that is compared with the bound.
    field:["timeInterval.start","timeInterval.end"],
};

const DAY=86400000;
const clocks=new Map();
function offsetAt(zone,instant) {
    if(!clocks.has(zone))clocks.set(zone,new Intl.DateTimeFormat("en-US",{timeZone:zone,hourCycle:"h23",
        year:"numeric",month:"numeric",day:"numeric",hour:"numeric",minute:"numeric",second:"numeric"}));
    const part=Object.fromEntries(clocks.get(zone).formatToParts(instant).map(({type,value})=>[type,Number(value)]));
    return Date.UTC(part.year,part.month-1,part.day,part.hour,part.minute,part.second)-instant;
}

// The instant at which a clock in `zone` shows the UTC digits of `digits` (whole seconds). Near a
// clock change the offsets of the day before and the day after differ: one of them gives the digits
// back, or neither (a skipped hour), or both (a repeated hour). `clockChange` decides the last two.
export function instantOf(digits,zone,clockChange) {
    const before=digits-offsetAt(zone,digits-DAY),after=digits-offsetAt(zone,digits+DAY);
    const shown=[before,after].filter(instant=>instant+offsetAt(zone,instant)===digits);
    return shown.length===1?shown[0]:clockChange==="offset-before"?before:after;
}

function edge(row,v) {
    const digits=Date.parse(row.request.query[v.option]);
    return v.zone==="written"?digits:instantOf(digits,v.zone==="caller"?row.callerTimeZone:row.listedUserTimeZone,v.clockChange);
}

// The seeded entries a list returns when its bounds are read as `start` and `end` say.
function listed(row,start,end) {
    const from=edge(row,start),to=edge(row,end);
    const point=(v,entry)=>v.field==="timeInterval.end"?entry+row.entryMs:entry;
    return row.entries.filter(entry=>{
        const a=point(start,entry),b=point(end,entry);
        return (start.bound==="inclusive"?a>=from:a>from) && (end.bound==="inclusive"?b<=to:b<to);
    });
}

const and=items=>items.length>1?items.slice(0,-1).join(", ")+" and "+items.at(-1):items[0];
// Who called, from the rows alone: the callers' time zones, the roles whose API keys called, and who installed an add-on that called.
function callers(rows) {
    const zones=[...new Set(rows.map(row=>row.callerTimeZone))].sort();
    const keys=[...new Set(rows.filter(row=>row.tokenType==="apiKey").map(row=>row.role))];
    const installers=[...new Set(rows.filter(row=>row.tokenType==="addon").map(row=>row.installedBy.replaceAll("_"," ")))].sort();
    const tokens=[keys.length===1?"the API key of the "+keys[0].replaceAll("_"," "):keys.length?"API keys of "+keys.length+" roles":"",
        installers.length?"an add-on token installed by the "+and(installers):""].filter(Boolean);
    return (zones.length===1?"a caller in ":"callers in ")+and(zones)+": "+and(tokens);
}

// The sentence of a window claim: the reading, then the scope the cited lists cover and no more.
export function windowStatement(v,rows) {
    const name="`"+v.option+"`",verb=v.field==="timeInterval.end"?"end":"start";
    const side=v.option==="start"?(v.bound==="inclusive"?"at or after":"after"):(v.bound==="inclusive"?"at or before":"before");
    const edges=rows.filter(row=>row.bound);
    return "The list keeps the entries that "+verb+" "+side+" "+name+"; an entry that "+verb+"s exactly on "+name+" is "+
        (v.bound==="inclusive"?"listed":"not listed")+". "+
        (v.zone==="written"?"Clockify reads the bound as the instant it spells.":
            "Clockify turns the bound into UTC and reads the digits as wall-clock time in the "+
            (v.zone==="caller"?"caller's time zone, not the listed user's":"listed user's time zone, not the caller's")+
            ". Digits in an hour that a clock change skips or repeats take the UTC offset in force "+
            (v.clockChange==="offset-before"?"before":"after")+" the change.")+
        " Measured in "+rows.length+" lists in the developer environment, with "+callers(rows)+"."+
        (edges.length?" "+edges.length+" of them put the bound on an entry's start or in the hour of a clock change, with "+callers(edges)+".":"");
}

export function verifyWindow(corpus,op,c) {
    const {rows,fail}=cited(corpus,c,"windows",true);
    const v=c.value,other=v.option==="start"?"end":"start";
    if(!op || c.id!==op.operationId+".filter."+v.option || c.subject!=="filter")fail("unexpected window claim");
    // A list has two bounds. The other one is read as its own claim says.
    const pair=op.claims.effect.find(x=>x.id===op.operationId+".filter."+other);
    if(pair?.label!=="observed" || pair.value?.match!=="range" || pair.value.option!==other)fail("the other bound has no observed reading");
    if(rows.some(o=>o.row.operationId!==op.operationId || o.row.status!==200 || !applies(c.context,o)))fail("unverified context");
    // Every list of a cited recording that tests both bounds or this one must be cited.
    const wanted=new Set();
    for(const {record,run} of new Map(rows.map(o=>[o.record,o])).values()) {
        for(const [index,row] of run.rows.entries())if((row.bound??v.option)===v.option)wanted.add(record.cassette+"#rows/"+index);
    }
    if(wanted.size!==rows.length || rows.some(o=>!wanted.has(o.location)))fail("cites a part of the measured lists");
    const fits=(reading,{row})=>equal(listed(row,...(v.option==="start"?[reading,pair.value]:[pair.value,reading])),row.returned.toSorted((a,b)=>a-b));
    const wrong=rows.find(o=>!fits(v,o));
    if(wrong)fail("disagrees with "+wrong.location);
    for(const zone of READINGS.zone)for(const bound of READINGS.bound)for(const clockChange of READINGS.clockChange)for(const field of READINGS.field) {
        const reading={...v,zone,bound,clockChange,field};
        if(!equal(reading,v) && rows.every(o=>fits(reading,o)))fail("the cited lists also fit "+JSON.stringify({zone,bound,clockChange,field}));
    }
    if(c.statement!==windowStatement(v,rows.map(o=>o.row)))fail("inconsistent statement");
    return scanned(c,rows);
}
