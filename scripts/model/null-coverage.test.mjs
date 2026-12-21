// Every null inside a 2xx answer body of the reads-* recordings has its observed nullability claim, and every such
// claim has its recorded null, per (operation, role, field). The *-paging recordings keep only {count, firstId} per
// page and are not answer bodies. The operations left without a claim are pinned by reason, so a lost claim, a lost
// row or a new answer shows up here (mission/runs/R12/null-gap.md has the full audit, raw worker rows included).
import assert from "node:assert/strict";
import {readFileSync,readdirSync} from "node:fs";
import test from "node:test";

const root=new URL("../../",import.meta.url);
const read=path=>JSON.parse(readFileSync(new URL(path,root),"utf8"));
const RECORDINGS="spec/evidence/recordings/";
const recordings=readdirSync(new URL(RECORDINGS,root)).filter(f=>/^reads-.*\.json$/.test(f) && !f.endsWith("-paging.json"))
    .map(f=>({file:f,...read(RECORDINGS+f)}));
const operations=readdirSync(new URL("spec/model/operations/",root)).map(f=>read("spec/model/operations/"+f));
const claims=operations.flatMap(op=>Object.values(op.claims??{}).flat()
    .filter(c=>c.family==="nullability" && c.label==="observed").map(c=>({operationId:op.operationId,claim:c})));

const ok=row=>row.status>=200 && row.status<300;
// Field paths in claim form: response.memberships[].costRate. A null answer (no body) is not a field.
function nullFields(value,path="response",out=new Set()) {
    if(value===null) {if(path!=="response")out.add(path);}
    else if(Array.isArray(value))value.forEach(v=>nullFields(v,path+"[]",out));
    else if(typeof value==="object")for(const [k,v] of Object.entries(value))nullFields(v,path+"."+k,out);
    return out;
}
const key=(operationId,role,field)=>operationId+" "+role+" "+field;

export function coverageGaps(recordings,claims) {
    const seen=new Set();
    for(const rec of recordings)for(const row of rec.rows)if(ok(row))
        for(const field of nullFields(row.response))seen.add(key(row.operationId,rec.context.role,field));
    const claimed=new Set(claims.map(({operationId,claim})=>key(operationId,claim.context.role,claim.field)));
    return {unclaimed:[...seen].filter(k=>!claimed.has(k)).sort(),unbacked:[...claimed].filter(k=>!seen.has(k)).sort()};
}

export function reasons(operations,recordings,claims) {
    const claimed=new Set(claims.map(c=>c.operationId));
    const rows=new Map(operations.map(op=>[op.operationId,[]]));
    for(const rec of recordings)for(const row of rec.rows)rows.get(row.operationId).push(row);
    const out={claimed:[],bodyWithoutNull:[],noBody:[],refusedOnly:[],noRow:[]};
    for(const [id,list] of rows) {
        const answered=list.filter(ok);
        const bucket=claimed.has(id)?"claimed":answered.some(r=>r.response!=null)?"bodyWithoutNull":
            answered.length?"noBody":list.length?"refusedOnly":"noRow";
        out[bucket].push(id);
    }
    for(const list of Object.values(out))list.sort();
    return out;
}

test("every recorded null in a 2xx body has its claim, and every claim its recorded null", () => {
    assert.ok(claims.length>=1265);
    assert.deepEqual(coverageGaps(recordings,claims),{unclaimed:[],unbacked:[]});
});

test("dropping the getWorkspaceInfo memberships[].costRate claim or adding an unclaimed null is caught", () => {
    const dropped=claims.filter(({claim})=>claim.id!=="getWorkspaceInfo.measured-null.memberships:item.costRate");
    assert.equal(dropped.length,claims.length-1);
    assert.deepEqual(coverageGaps(recordings,dropped).unclaimed,["getWorkspaceInfo owner response.memberships[].costRate"]);
    // A recorded tag answer with a null that no claim states.
    const extra={file:"fixture",context:{role:"member"},rows:[{operationId:"getWorkspacesWorkspaceIdTags",status:200,response:[{id:"t",note:null}]}]};
    assert.deepEqual(coverageGaps([...recordings,extra],claims).unclaimed,["getWorkspacesWorkspaceIdTags member response[].note"]);
    // A refusal or a bodiless answer decides nothing.
    const refused={file:"fixture",context:{role:"member"},rows:[{operationId:"getWorkspacesWorkspaceIdTags",status:403,response:{message:null}},
        {operationId:"deleteInvoice",status:200,response:null}]};
    assert.deepEqual(coverageGaps([...recordings,refused],claims),{unclaimed:[],unbacked:[]});
});

test("dropping every recording that shows a claimed null leaves that claim unbacked", () => {
    const backing=recordings.filter(r=>r.rows.some(row=>ok(row) && row.operationId==="getWorkspaceInfo" &&
        r.context.role==="owner" && nullFields(row.response).has("response.memberships[].costRate")));
    assert.ok(backing.length>=1);
    const gaps=coverageGaps(recordings.filter(r=>!backing.includes(r)),claims);
    assert.ok(gaps.unbacked.includes("getWorkspaceInfo owner response.memberships[].costRate"));
});

// The 83 operations without an observed null, as the reads-* recordings stand. null-gap.md splits noBody into
// 16 bodiless answers, 5 bodies the worker cut at 4096 characters (updateMemberProfile, updateUserCostRate,
// updateUserHourlyRate, updateWorkspaceCostRate, plus the non-workspace getAllMyWorkspaces kept out of the
// recordings) and exportInvoice's PDF; noRow into 9 operations no worker called, routes kept out of the recording
// format (getCurrentUser, getAllMyWorkspaces, uploadImage, the off-host searchAuditLogs variants) and
// createApprrovalRequest_1, whose logged {type} placeholder fails the recorded-path rule.
test("the operations without an observed null are pinned by reason", () => {
    const r=reasons(operations,recordings,claims);
    assert.equal(operations.length,175);
    assert.equal(r.claimed.length,92);
    assert.deepEqual(r.bodyWithoutNull,["addExpenseCategory","addInvoice","addNewGroup","addUsersToGroup","archiveExpenseCategory",
        "createApprovalForOtherWithType","createWebhook","deleteGroup","deleteWorkspacesWorkspaceIdTagsTagId","findAllGroupsOnWorkspace",
        "findUserTeamManagers","getAllTimeOffRequestsOnWorkspace","getBalanceForUser","getBalancesForPolicy","getDeletedEntityInfo",
        "getExpenseCategories","getInvoicePayments","getInvoiceSettings","getUpdatedEntityInfo","getUserCapacityTotal","getWebhookById",
        "getWebhookEventStatusesWithLatestLog","getWebhookLogs","getWebhooksOnWorkspace","getWorkspacesWorkspaceIdSharedReports",
        "getWorkspacesWorkspaceIdTags","getWorkspacesWorkspaceIdTagsTagId","patchWorkspacesWorkspaceIdWebhooksWebhookIdToken",
        "postWorkspacesWorkspaceIdTags","putWorkspacesWorkspaceIdTagsTagId","removeUserFromGroup","resubmitEntriesForApprovalForUser",
        "submitApprovalRequest","submitApprovalRequestForUser","updateExpenseCategory","updateGroup","updateWebhook"]);
    assert.deepEqual(r.noBody,["changeInvoiceStatus","createBalanceAssignment","deleteBalanceAssignment","deleteExpense",
        "deleteExpenseCategory","deleteInvoice","deleteTimeOffPolicy","deleteWebhook","deleteWorkspaceCustomField",
        "deleteWorkspacesWorkspaceIdSharedReportsSharedReportId","deleteWorkspacesWorkspaceIdTimeEntriesTimeEntryId","exportInvoice",
        "getScheduledAssignmentsOnProject","patchWorkspacesWorkspaceIdTimeEntriesInvoiced","publishAssignments","updateBalance",
        "updateBalanceAssignment","updateMemberProfile","updateUserCostRate","updateUserHourlyRate","updateWorkspaceCostRate"]);
    assert.deepEqual(r.refusedOnly,["addLimitedUsersWithInfo","addUserToWorkspace","deleteTimeOffRequest","removeMember",
        "removeUserManagerRole","resubmitEntriesForApproval","updateInvoiceSettings","updateTaskBillableRate","updateTaskCostRate",
        "updateUserStatus","updateWorkspaceBillableRate"]);
    assert.deepEqual(r.noRow,["addWorkspace","createApprrovalRequest_1","downloadExpenseReceipt","generateAttendanceReport",
        "generateDetailedReport","generateDetailedReportV1","generateSummaryReport","generateWeeklyReport","getAddonWebhooksOnWorkspace",
        "getAllMyWorkspaces","getCurrentUser","getSharedReportsSharedReportId","searchAuditLogs","uploadImage"]);
});
