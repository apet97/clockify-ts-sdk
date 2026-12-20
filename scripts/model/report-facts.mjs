import {isDeepStrictEqual as equal} from "node:util";
import {observe,support} from "./outcomes.mjs";

// Observed report claims decided by spec/evidence/recordings/reports.json
// (feature "reports", pool "measured"). The recording seeds nine entries with
// known starts, ends, projects, tags, users and rates, then reads them. Every
// fact below is computed from the rows alone: where a fact chooses between
// readings (instant or wall-clock bounds, per-entry or total rounding, …) all
// readings are tried and exactly one must agree with every deciding row.

export const REPORT_RECORDING="spec/evidence/recordings/reports.json";
const HOUR=3_600_000;

const seconds=t=>Date.parse(t)/1000;
function zoneOffsetMs(instant,timeZone) {
    const parts=new Intl.DateTimeFormat("en-US",{timeZone,hourCycle:"h23",year:"numeric",month:"2-digit",day:"2-digit",
        hour:"2-digit",minute:"2-digit",second:"2-digit"}).formatToParts(new Date(instant));
    const n=Object.fromEntries(parts.filter(p=>p.type!=="literal").map(p=>[p.type,Number(p.value)]));
    return Date.UTC(n.year,n.month-1,n.day,n.hour,n.minute,n.second)-Math.floor(instant/1000)*1000;
}
// The instant whose wall-clock time in timeZone has the digits of text (offset ignored).
function wallClock(text,timeZone) {
    const wall=Date.parse(String(text).replace(/(?:Z|[+-]\d{2}:?\d{2})$/i,"")+"Z");
    let at=wall;
    for(let i=0;i<2;i++)at=wall-zoneOffsetMs(at,timeZone);
    return at;
}

function seed(rows) {
    const byCase=new Map(rows.map((row,index)=>[row.case,{row,index}]));
    const get=name=>byCase.get(name)?.row;
    const project=get("seed.project-a")?.response;
    const entries=rows.filter(r=>/^seed\.e\d+$/.test(r.case) && r.status===201).map(r=>({
        name:r.case.slice(5),id:r.response.id,userId:r.response.userId,role:r.role,
        start:Date.parse(r.request.body.start),end:Date.parse(r.request.body.end),
        billable:r.request.body.billable===true,projectId:r.request.body.projectId,tagIds:r.request.body.tagIds??[],
    }));
    for(const e of entries)e.secs=(e.end-e.start)/1000;
    return {byCase,get,entries,rate:project?.hourlyRate?.amount,cost:project?.costRate?.amount,
        projectA:project?.id,tags:[get("seed.tag-T1")?.response?.id,get("seed.tag-T2")?.response?.id]};
}

const total=row=>row?.status===200 ? (row.response?.totals?.[0] ?? null) : undefined;

// Readings of a report range.
const rangeReadings=[];
for(const bounds of ["instant-utc","request-zone-wall-clock"])
    for(const start of ["inclusive","exclusive"])
        for(const end of ["inclusive","exclusive"])
            for(const by of ["start","overlap"])
                for(const counted of ["whole","clipped"])rangeReadings.push({bounds,start,end,by,counted});

function rangeTotal(s,body,reading) {
    const zone=reading.bounds==="instant-utc"?"UTC":body.timeZone;
    const from=wallClock(body.dateRangeStart,zone),to=wallClock(body.dateRangeEnd,zone);
    const after=(t,b,inc)=>inc?t>=b:t>b,before=(t,b,inc)=>inc?t<=b:t<b;
    let secs=0,count=0;
    for(const e of s.entries) {
        const inside=reading.by==="start" ? after(e.start,from,reading.start==="inclusive") && before(e.start,to,reading.end==="inclusive") :
            e.end>from && before(e.start,to,reading.end==="inclusive");
        if(!inside)continue;
        count++;
        secs+=reading.counted==="whole"?e.secs:(Math.min(e.end,to)-Math.max(e.start,from))/1000;
    }
    return {secs,count};
}

const RANGE_CASES=["summary.mode-EARNED","summary.zone-Europe/Belgrade","summary.zone-America/New_York",
    "summary.bound-end-at-start","summary.bound-start-at-end","summary.bound-inside"];
function rangeReading(s) {
    const agree=rangeReadings.filter(reading=>RANGE_CASES.every(name=>{
        const row=s.get(name),t=total(row);
        if(!t)return false;
        const {secs,count}=rangeTotal(s,row.request.body,reading);
        return t.totalTime===secs && t.entriesCount===count;
    }));
    return agree.length===1?agree[0]:undefined;
}

const round=(mode,x)=>mode==="up"?Math.floor(x+0.5):mode==="down"?Math.ceil(x-0.5):
    (Math.abs(x%1)===0.5?2*Math.round(x/2):Math.round(x));
function roundingReading(s) {
    const settings=s.get("summary.rounding")?.workspace?.round;
    const t=total(s.get("summary.rounding"));
    if(!t || settings?.round!=="Round to nearest")return;
    const step=Number(settings.minutes)*60;
    const day=s.entries.filter(e=>e.start>=Date.parse("2022-03-15T00:00:00Z") && e.start<Date.parse("2022-03-16T00:00:00Z"));
    const agree=[];
    for(const perEntry of [true,false])for(const ties of ["up","down","even"])for(const amountFrom of ["rounded","exact"]) {
        const r=x=>round(ties,x/step)*step;
        const bill=day.filter(e=>e.billable);
        const time=perEntry?day.reduce((a,e)=>a+r(e.secs),0):r(day.reduce((a,e)=>a+e.secs,0));
        const billTime=perEntry?bill.reduce((a,e)=>a+r(e.secs),0):r(bill.reduce((a,e)=>a+e.secs,0));
        const exact=bill.reduce((a,e)=>a+e.secs,0);
        const amount=(amountFrom==="rounded"?billTime:exact)*s.rate/3600;
        if(t.totalTime===time && t.totalBillableTime===billTime && Math.abs(t.totalAmount-amount)<1e-6)agree.push({perEntry,ties,amountFrom});
    }
    return agree.length===1?{step:String(settings.minutes),...agree[0]}:undefined;
}

function dayEntries(s){return s.entries.filter(e=>e.start>=Date.parse("2022-03-15T00:00:00Z") && e.start<Date.parse("2022-03-16T00:00:00Z"));}

function amountsReading(s) {
    const [earned,cost,profit]=["EARNED","COST","PROFIT"].map(m=>total(s.get("summary.mode-"+m)));
    if(!earned || !cost || !profit)return;
    const onA=dayEntries(s).filter(e=>e.projectId===s.projectA && e.billable);
    const billSecs=onA.reduce((a,e)=>a+e.secs,0);
    const agree=[];
    for(const unit of ["minor","major"]) {
        const scale=unit==="minor"?1:1/100;
        const e=billSecs*s.rate/3600*scale,c=billSecs*s.cost/3600*scale;
        if(Math.abs(earned.totalAmount-e)>1e-6 || Math.abs(cost.totalAmount-c)>1e-6)continue;
        const byCurrency=earned.amounts?.[0]?.amountByCurrency?.[0]?.amount;
        const detail=s.get("detailed.full")?.response?.timeentries ?? [];
        const rowsKnown=detail.filter(r=>r.billable && r.projectId===s.projectA);
        const exactRows=rowsKnown.every(r=>Math.abs(r.earnedAmount-r.timeInterval.duration*s.rate/3600*scale)<1e-6);
        const halves=rowsKnown.filter(r=>Math.abs(r.earnedAmount%1)===0.5);
        const rowAmount=!rowsKnown.length || !exactRows?"other":rowsKnown.every(r=>r.amount===Math.floor(r.earnedAmount+0.5))?
            (halves.length?"rounded-half-up":"rounded"):rowsKnown.every(r=>r.amount===r.earnedAmount)?"unrounded":"other";
        agree.push({unit,rowAmount,totalAmount:earned.totalAmount===Math.round(e)?"rounded":"unrounded",
            amountByCurrency:byCurrency===Math.round(e)?"rounded":byCurrency===e?"unrounded":"other",
            profit:Math.abs(profit.totalAmount-(earned.totalAmount-cost.totalAmount))<1e-6?"earned-minus-cost":"other"});
    }
    return agree.length===1?agree[0]:undefined;
}

function earnedTime(s) {
    const out={};
    for(const mode of ["EARNED","COST","PROFIT","HIDE_AMOUNT"]) {
        const t=total(s.get("summary.mode-"+mode));
        if(!t)return;
        out[mode]=t.totalBillableTime>0;
    }
    const bill=dayEntries(s).filter(e=>e.billable).reduce((a,e)=>a+e.secs,0);
    if(total(s.get("summary.mode-EARNED")).totalBillableTime!==bill)return;
    return out;
}

function multiTag(s) {
    const row=s.get("summary.group-tag"),t=total(row);
    if(!t)return;
    const both=s.entries.filter(e=>e.tagIds.length===2);
    if(both.length!==1)return;
    const groups=row.response.groupOne;
    const combined=groups.filter(g=>Array.isArray(g._id) && g._id.length===2 && equal([...g._id].sort(),[...both[0].tagIds].sort()));
    const sum=groups.reduce((a,g)=>a+g.duration,0);
    return {group:combined.length===1 && combined[0].duration===both[0].secs?"combined":"other",
        counted:sum===t.totalTime?"once":"more-than-once"};
}

function lagReading(rows) {
    const rounds={create:[300,1],edit:[600,1],delete:[0,0]};
    let latest=0,seen=0;
    for(const [round,[secs,count]] of Object.entries(rounds)) {
        for(const kind of ["detailed","summary"]) {
            const polls=rows.filter(r=>r.case===`lag.${round}.${kind}` && r.status===200);
            if(!polls.length)return;
            const agrees=r=>{
                const t=r.response?.totals?.[0];
                const n=kind==="detailed"?(r.response?.timeentries?.length ?? 0):(t?.entriesCount ?? 0);
                const d=kind==="detailed"?(r.response?.timeentries ?? []).reduce((a,e)=>a+(e.timeInterval?.duration ?? 0),0):(t?.totalTime ?? 0);
                return n===count && d===secs;
            };
            const first=polls.findIndex(agrees);
            if(first<0)return;
            for(const p of polls.slice(0,first))latest=Math.max(latest,p.afterMs);
            seen++;
        }
    }
    return seen===6?{read:"report",symptom:"stale",seenUpToMs:latest}:undefined;
}

function pageSize(s,kind) {
    const rows=[...s.byCase.values()].map(x=>x.row).filter(r=>r.case.startsWith(kind+".page-size-") && /^\d+$/.test(r.case.slice(kind.length+11)));
    const accepted=rows.filter(r=>r.status===200).map(r=>Number(r.case.slice(kind.length+11))).filter(n=>n>0);
    const refused=rows.filter(r=>r.status>=400).map(r=>Number(r.case.slice(kind.length+11)));
    if(!accepted.length || !refused.length)return;
    const largestAccepted=Math.max(...accepted),smallestRefused=Math.min(...refused);
    if(smallestRefused<=largestAccepted)return;
    const param=kind==="detailed"?"detailedFilter":"attendanceFilter";
    return {pageParam:param+".page",sizeParam:param+".pageSize",largestAccepted,
        ...(smallestRefused===largestAccepted+1 && {serverMax:largestAccepted})};
}

function detailedPaging(s) {
    const ids=name=>s.get(name)?.response?.timeentries?.map(e=>e._id);
    const full=ids("detailed.full"),p1=ids("detailed.page-size-4-page-1"),p2=ids("detailed.page-size-4-page-2"),
        p3=ids("detailed.page-size-4-page-3"),zero=ids("detailed.page-size-0"),pz=ids("detailed.page-0"),pn=ids("detailed.page--1");
    if(!full || !p1 || !p2 || !p3 || !zero || !pz || !pn)return;
    return {firstPage:equal(p1,full.slice(0,4)) && equal(p2,full.slice(4,8))?1:"other",pastLast:p3.length===0?"empty":"other",
        pageSizeZero:equal(zero,full)?"all-rows":"other",pageBelowOne:equal(pz,p1) && equal(pn,p1)?"first-page":"other"};
}

function defaultSort(s) {
    const full=s.get("detailed.full")?.response?.timeentries;
    const desc=s.get("detailed.sort-DATE-DESCENDING")?.response?.timeentries;
    const asc=s.get("detailed.sort-DATE-ASCENDING")?.response?.timeentries;
    if(!full || !desc || !asc)return;
    const starts=full.map(e=>Date.parse(e.timeInterval.start));
    const sorted=starts.every((t,i)=>i===0 || starts[i-1]>t);
    return {column:"DATE",order:sorted && equal(full.map(e=>e._id),desc.map(e=>e._id)) &&
        equal(asc.map(e=>e._id),[...desc].reverse().map(e=>e._id))?"DESCENDING":"other"};
}

const tagModes={
    any:(tags,set)=>tags.some(t=>set.includes(t)),
    all:(tags,set)=>set.every(t=>tags.includes(t)),
    only:(tags,set)=>tags.length>0 && tags.every(t=>set.includes(t)),
    none:(tags,set)=>!tags.some(t=>set.includes(t)),
    "not-only":(tags,set)=>!(tags.length>0 && tags.every(t=>set.includes(t))),
    "not-all":(tags,set)=>!set.every(t=>tags.includes(t)),
};
function tagFilter(s) {
    const cases={CONTAINS:["detailed.tags-contains-T1","detailed.tags-contains-T1-T2"],DOES_NOT_CONTAIN:["detailed.tags-not-T1"],
        CONTAINS_ONLY:["detailed.tags-only-T1"]};
    const day=dayEntries(s),out={};
    for(const [contains,names] of Object.entries(cases)) {
        const fits=Object.keys(tagModes).filter(mode=>names.every(name=>{
            const row=s.get(name);
            if(row?.status!==200)return false;
            const set=row.request.body.tags.ids;
            const want=day.filter(e=>tagModes[mode](e.tagIds,set)).map(e=>e.id).sort();
            return equal(row.response.timeentries.map(e=>e._id).sort(),want);
        }));
        out[contains]=fits.length===1?fits[0]:fits.length?fits.join("|"):"none-fit";
    }
    return out;
}

function otherFilters(s) {
    const day=dayEntries(s);
    const ids=name=>s.get(name)?.status===200?s.get(name).response.timeentries.map(e=>e._id).sort():undefined;
    const want=f=>day.filter(f).map(e=>e.id).sort();
    const member=s.entries.find(e=>e.role==="member"),invoiced=s.entries.find(e=>e.name==="e4");
    if(!member || !invoiced)return;
    const check=(name,f)=>equal(ids(name),want(f));
    return {
        billable:check("detailed.billable-true",e=>e.billable) && check("detailed.billable-false",e=>!e.billable)?"equal":"other",
        users:check("detailed.users-member",e=>e.userId===member.userId) && check("detailed.users-not-member",e=>e.userId!==member.userId)?"contains":"other",
        invoicingState:check("detailed.invoicing-INVOICED",e=>e.id===invoiced.id) && check("detailed.invoicing-UNINVOICED",e=>e.id!==invoiced.id)?"flag":"other",
        description:check("detailed.description-e1",e=>e.name==="e1") && check("detailed.description-prefix",()=>true)?"contains":"other",
    };
}

function emptyShape(s,mode) {
    const row=s.get("summary.empty-"+mode);
    if(row?.status!==200)return;
    return {totals:{$len:row.response.totals.length},groupOne:{$len:row.response.groupOne.length}};
}

function roleView(s,role) {
    const owner=total(s.get("summary.mode-HIDE_AMOUNT")),row=s.get("summary.role-hide-"+role),t=total(row);
    if(!owner || !t)return;
    const users=new Set(dayEntries(s).map(e=>e.userId)).size;
    return {entriesCount:t.entriesCount===owner.entriesCount?"all":"own",groups:row.response.groupOne.length===users?"every-user":"other",
        amounts:t.amounts?.length===0?"hidden":"shown"};
}

const refusal=(s,name)=>{
    const row=s.get(name);
    return row && row.status>=400 ? {status:row.status,code:row.response?.code ?? null} : undefined;
};

function sharedView(s) {
    const create=s.get("shared.create"),view=s.get("shared.view"),member=s.get("shared.view-member"),
        update=s.get("shared.member-update"),gone=s.get("shared.view-after-delete");
    if(create?.status!==200 || !view || !member || !update || !gone)return;
    const t=total(view),m=total(member),direct=total(s.get("summary.mode-EARNED"));
    return {isPublic:create.response.isPublic===true,ownerView:view.status,memberView:member.status,
        totals:t && m && direct && t.totalTime===direct.totalTime && m.totalTime===direct.totalTime?"same-as-summary":"other",
        memberUpdate:update.status,afterDelete:gone.status};
}

// Claim id → statement, deciding cases and the computed value.
export const FACTS={
    "data.range-bounds":{
        statement:"Report bounds are wall-clock times in the request timeZone (a trailing Z is read as wall-clock digits); both ends are inclusive; a bound with another offset is refused.",
        cases:[...RANGE_CASES,"summary.bound-offset"],
        value:s=>{const r=rangeReading(s),off=refusal(s,"summary.bound-offset");
            return r && off && {kind:"note",pattern:{bounds:r.bounds,start:r.start,end:r.end,otherOffset:off.status===400?"refused":"other"}};},
    },
    "data.range-crossing":{
        statement:"An entry belongs to the report range by its start and counts with its whole duration, even when it ends after the range.",
        cases:RANGE_CASES,
        value:s=>{const r=rangeReading(s);return r && {kind:"note",pattern:{by:r.by,counted:r.counted}};},
    },
    "data.entry-rounding":{
        statement:"With rounding on, each entry's duration is rounded to the workspace step before the totals are added, an exact half rounds up, and the amount is computed from the rounded durations.",
        cases:["summary.rounding"],
        value:s=>{const r=roundingReading(s);return r && {kind:"note",pattern:{round:"nearest",step:r.step,perEntry:r.perEntry,ties:r.ties,amountFrom:r.amountFrom}};},
    },
    "data.earned-time":{
        statement:"totalBillableTime is reported only when amountShown is EARNED; COST, PROFIT and HIDE_AMOUNT report 0.",
        cases:["summary.mode-EARNED","summary.mode-COST","summary.mode-PROFIT","summary.mode-HIDE_AMOUNT"],
        value:s=>{const r=earnedTime(s);return r && {kind:"note",pattern:r};},
    },
    "data.report-amounts":{
        statement:"Report money is in minor units of the rate (hourly rate amount × hours), not rounded in totalAmount or a detailed row's earnedAmount; amountByCurrency and a detailed row's amount are rounded to a whole minor unit, a half up; PROFIT is EARNED minus COST.",
        cases:["summary.mode-EARNED","summary.mode-COST","summary.mode-PROFIT","detailed.full"],
        value:s=>{const r=amountsReading(s);return r && {kind:"note",pattern:r};},
    },
    "data.multi-tag":{
        statement:"Grouped by tag, an entry with two tags forms one group whose _id lists both tag IDs, and it is counted once in the totals.",
        cases:["summary.group-tag"],
        value:s=>{const r=multiTag(s);return r && {kind:"note",pattern:r};},
    },
    "data.lag":{
        statement:"Detailed and summary reports read right after an entry create, edit and delete already showed the change on the first read.",
        cases:["lag.create.detailed","lag.create.summary","lag.edit.detailed","lag.edit.summary","lag.delete.detailed","lag.delete.summary"],
        value:(s,rows)=>lagReading(rows),
    },
    "generateDetailedReport.pageSize":{
        statement:"detailedFilter.pageSize up to 1000 is accepted and 1001 is refused.",
        cases:["detailed.page-size-1","detailed.page-size-1000","detailed.page-size-1001","detailed.page-size-5000"],
        value:s=>pageSize(s,"detailed"),
    },
    "generateAttendanceReport.pageSize":{
        statement:"attendanceFilter.pageSize up to 201 is accepted and 202 is refused.",
        cases:["attendance.page-size-200","attendance.page-size-201","attendance.page-size-202","attendance.page-size-1001"],
        value:s=>pageSize(s,"attendance"),
    },
    "generateDetailedReportV1.amount":{
        statement:"An expense created with amount 12.345 (major units) is reported as 1235 minor units: the half cent rounds up.",
        cases:["seed.expense","expense.detailed"],
        value:s=>{
            const sent=s.get("seed.expense"),report=s.get("expense.detailed");
            if(sent?.status!==201 || report?.status!==200)return;
            const major=sent.request.body.amount,rows=report.response.expenses ?? [];
            const one=rows.length===1 && rows[0].id===undefined ? rows[0] : rows.find(r=>r.id===sent.response.id) ?? rows[0];
            if(rows.length!==1 || typeof major!=="number")return;
            const cents=major*100;
            return {kind:"note",pattern:{sentUnit:"major",reportedUnit:one.amount===Math.round(cents) || one.amount===Math.ceil(cents) ||
                one.amount===Math.floor(cents)?"minor":"other",halfCent:one.amount===Math.floor(cents)+1?"up":"down",
                total:report.response.totals?.totalAmount===one.amount?"same":"other"}};
        },
    },
    "generateDetailedReport.paging":{
        statement:"Detailed report pages start at 1; a page past the last row is empty; pageSize 0 returns every row and a page below 1 is read as page 1.",
        cases:["detailed.full","detailed.page-size-4-page-1","detailed.page-size-4-page-2","detailed.page-size-4-page-3","detailed.page-size-0","detailed.page-0","detailed.page--1"],
        value:s=>{const r=detailedPaging(s);return r && {kind:"note",pattern:r};},
    },
    "generateDetailedReport.order.default":{
        statement:"Without sortColumn the detailed report lists entries by start, latest first (DATE, DESCENDING).",
        cases:["detailed.full","detailed.sort-DATE-DESCENDING","detailed.sort-DATE-ASCENDING"],
        value:s=>{const r=defaultSort(s);return r && {kind:"note",pattern:r};},
    },
    "generateDetailedReport.filter.tags":{
        statement:"Tag filter: CONTAINS keeps entries with any listed tag; DOES_NOT_CONTAIN drops only entries whose tags are all listed (an entry with a listed and an unlisted tag stays); CONTAINS_ONLY with one tag kept the two-tag entry too.",
        cases:["detailed.tags-contains-T1","detailed.tags-contains-T1-T2","detailed.tags-not-T1","detailed.tags-only-T1"],
        value:s=>({kind:"note",pattern:tagFilter(s)}),
    },
    "generateDetailedReport.filter.other":{
        statement:"billable keeps entries with that flag; users CONTAINS and DOES_NOT_CONTAIN select by user; invoicingState selects by the invoiced flag; description matches as a substring.",
        cases:["detailed.billable-true","detailed.billable-false","detailed.users-member","detailed.users-not-member",
            "detailed.invoicing-INVOICED","detailed.invoicing-UNINVOICED","detailed.description-e1","detailed.description-prefix"],
        value:s=>{const r=otherFilters(s);return r && {kind:"note",pattern:r};},
    },
    "generateDetailedReport.errors.page-size":{
        statement:"A detailedFilter.pageSize above 1000 was answered with this status and code.",
        cases:["detailed.page-size-1001"],value:s=>refusal(s,"detailed.page-size-1001"),
    },
    "generateDetailedReport.errors.no-detailed-filter":{
        statement:"A detailed report request without detailedFilter was answered with this status and code.",
        cases:["detailed.no-detailed-filter"],value:s=>refusal(s,"detailed.no-detailed-filter"),
    },
    "generateSummaryReport.errors.offset-bound":{
        statement:"A range bound with an offset other than Z was answered with this status and code.",
        cases:["summary.bound-offset"],value:s=>refusal(s,"summary.bound-offset"),
    },
    "generateWeeklyReport.errors.subgroup":{
        statement:"weeklyFilter group PROJECT with subgroup EARNED was answered with this status and code.",
        cases:["weekly.project-earned"],value:s=>refusal(s,"weekly.project-earned"),
    },
    "generateAttendanceReport.errors.page-size":{
        statement:"An attendanceFilter.pageSize of 1001 was answered with this status and code.",
        cases:["attendance.page-size-1001"],value:s=>refusal(s,"attendance.page-size-1001"),
    },
    "debt.empty-cost":{
        statement:"A COST summary of an interval with no entries has empty totals and groupOne arrays.",
        cases:["summary.empty-COST"],value:s=>{const r=emptyShape(s,"COST");return r && {kind:"note",pattern:r};},
    },
    "debt.empty-profit":{
        statement:"A PROFIT summary of an interval with no entries has empty totals and groupOne arrays.",
        cases:["summary.empty-PROFIT"],value:s=>{const r=emptyShape(s,"PROFIT");return r && {kind:"note",pattern:r};},
    },
    "getSharedReportsSharedReportId.view":{
        statement:"A public fixed-date summary shared report shows the same totals as the summary it was made from, to the owner and to a member; a member's update is refused; after delete it is 404.",
        cases:["shared.create","shared.view","shared.view-member","shared.member-update","shared.view-after-delete","summary.mode-EARNED"],
        value:s=>{const r=sharedView(s);return r && {kind:"note",pattern:r};},
    },
};
for(const role of ["admin","team_manager","project_manager","member"]) {
    FACTS[`generateSummaryReport.role.${role}`]={
        statement:"With amountShown HIDE_AMOUNT this role saw every user's entries in a summary grouped by user, with amounts hidden.",
        cases:["summary.mode-HIDE_AMOUNT","summary.role-hide-"+role],role,
        value:s=>{const r=roleView(s,role);return r && {kind:"note",pattern:r};},
    };
}
for(const role of ["team_manager","project_manager","member"]) {
    FACTS[`generateSummaryReport.errors.earned.${role}`]={
        statement:"With onlyAdminsSeeBillableRates on, an EARNED summary requested by this role was answered with this status and code.",
        cases:["summary.role-"+role],role,value:s=>refusal(s,"summary.role-"+role),
    };
}

// The same request with each role key: a refusal, or what the role sees next to the owner's answer.
const count={
    detailed:r=>r.response?.timeentries?.length,
    weekly:r=>r.response?.totals?.[0]?.totalTime,
    attendance:r=>r.response?.entities?.length,
    expense:r=>r.response?.expenses?.length,
};
function roleSees(s,name,owner,measure) {
    const row=s.get(name),base=s.get(owner);
    if(!row || base?.status!==200)return;
    if(row.status!==200)return {kind:"note",pattern:{status:row.status,code:row.response?.code ?? null}};
    const keys=r=>(r.response?.keys ?? []).join(",");
    if(keys(row)!==keys(base))return {kind:"note",pattern:{status:200,sees:"other-shape",keys:keys(row)}};
    const mine=count[measure](row),theirs=count[measure](base);
    if(!Number.isFinite(mine) || !Number.isFinite(theirs))return;
    return {kind:"note",pattern:{status:200,sees:mine===theirs?"same-as-owner":mine===0?"nothing":"less-than-owner"}};
}
const roleViews={
    generateDetailedReport:["detailed.role.R.view","detailed.full","detailed","A HIDE_AMOUNT detailed report of the seeded day, read by this role, compared with the owner's rows."],
    generateWeeklyReport:["weekly.role.R.user-time","weekly.user-time","weekly","A HIDE_AMOUNT weekly report (USER, TIME), read by this role, compared with the owner's total time."],
    generateAttendanceReport:["attendance.role.R.page-size-201","attendance.page-size-201","attendance","A HIDE_AMOUNT attendance report with pageSize 201, read by this role, compared with the owner's rows."],
    generateDetailedReportV1:["expense.role.R.detailed","expense.detailed","expense","A HIDE_AMOUNT expense report of the seeded day, read by this role, compared with the owner's expenses."],
};
const roleRefusals={
    "generateDetailedReport.errors.page-size":["detailed.role.R.page-size-1001","A detailedFilter.pageSize of 1001 requested by this role was answered with this status and code."],
    "generateDetailedReport.errors.no-detailed-filter":["detailed.role.R.no-detailed-filter","A detailed report request without detailedFilter, by this role, was answered with this status and code."],
    "generateSummaryReport.errors.offset-bound":["summary.role.R.bound-offset","A range bound with an offset other than Z, requested by this role, was answered with this status and code."],
    "generateWeeklyReport.errors.subgroup":["weekly.role.R.project-earned","weeklyFilter group PROJECT with subgroup EARNED, requested by this role, was answered with this status and code."],
    "generateAttendanceReport.errors.page-size":["attendance.role.R.page-size-202","An attendanceFilter.pageSize of 202 requested by this role was answered with this status and code."],
};
for(const role of ["admin","team_manager","project_manager","member"]) {
    for(const [op,[mine,owner,measure,statement]] of Object.entries(roleViews)) {
        const name=mine.replace("R",role);
        FACTS[`${op}.role.${role}`]={statement,cases:[owner,name],role,value:s=>roleSees(s,name,owner,measure)};
    }
    for(const [id,[mine,statement]] of Object.entries(roleRefusals)) {
        const name=mine.replace("R",role);
        FACTS[`${id}.${role}`]={statement,cases:[name],role,value:s=>refusal(s,name)};
    }
    const list=`shared.role.${role}.list`;
    FACTS[`getWorkspacesWorkspaceIdSharedReports.role.${role}`]={
        statement:"The shared report list, read by this role, was answered with this status.",cases:[list],role,
        value:s=>{const r=s.get(list);return r && {kind:"note",pattern:{status:r.status}};},
    };
}

export function verifyReportFact(corpus,c) {
    const fail=reason=>{throw new Error(c.id+": "+reason);};
    const fact=FACTS[c.id];
    if(!fact)fail("no report fact for this claim");
    if(c.label!=="observed" || c.conflict || c.evidence.length!==1 || c.evidence[0].kind!=="recording")fail("unsupported report evidence");
    if(c.statement!==fact.statement)fail("inconsistent statement");
    const cited=c.evidence[0].rows.map(location=>corpus.cite(location,"reports"));
    if(new Set(cited.map(o=>o.record)).size!==1 || cited[0].record.cassette!==REPORT_RECORDING)fail("rows from another recording");
    const rows=cited[0].run.rows;
    const cases=new Set(cited.map(o=>o.row.case));
    if(cases.size!==cited.length || fact.cases.some(name=>!cases.has(name)) || cited.some(o=>!fact.cases.includes(o.row.case)))fail("cite exactly the deciding rows");
    const s=seed(rows);
    if(!s.entries.length || !Number.isSafeInteger(s.rate))fail("recording has no seed");
    const deciding=cited.filter(o=>o.row.role===(fact.role ?? "owner"));
    const {role,plan,tokenType,environment,...rest}=c.context;
    if(Object.keys(rest).length || role!==(fact.role ?? "owner") || plan!==deciding[0]?.row.plan || tokenType!=="apiKey" || environment!=="developer")fail("unverified context");
    const value=fact.value(s,rows);
    if(value===undefined || value===null)fail("the rows decide no single value");
    if(!equal(c.value,value))fail("disagrees with the cited rows");
    const scan=support();
    for(const obs of cited)observe(scan,obs);
    return {claim:c,scan};
}

// Exported for tests and for the twin's agreement checks.
export const internals={seed,rangeReading,rangeTotal,roundingReading,amountsReading,tagFilter,wallClock,HOUR,seconds};
