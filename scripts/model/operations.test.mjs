import {test} from "node:test";
import assert from "node:assert/strict";
import { routes,scaffold,checkOperation,documentedEffect,replyRecords } from "./operations.mjs";
import { documents } from "./sources.mjs";
import { graph } from "./graph.mjs";
import { families } from "./schema.mjs";

const docs=documents();
const catalog=routes(docs);
const find=name=>catalog.find(d=>d.action===name);

test("the actual 175 public operations resolve to the pinned document and every family has a labelled claim",()=>{
    assert.equal(catalog.length,175);
    for(const route of catalog) {
        const op=scaffold(route,docs);
        checkOperation(op,route,docs);
        assert.deepEqual(Object.keys(op.claims),families);
        graph(Object.values(op.claims).flat().map(claim=>({claim,op})),new Set());
    }
    const project=scaffold(find("projects.get"),docs);
    assert.equal(project.claims.effect[0].value.kind,"read");
    assert.equal(project.claims.repeatSafe[0].rule,"http-method");
    assert.equal(scaffold(find("projects.create"),docs).claims.effect[0].value.kind,"create");
    assert.equal(scaffold(find("webhooks.updateToken"),docs).claims.effect[0].value.kind,"action");
    for(const key of ["workspaces.addUser","workspaces.addLimitedUsersWithInfo","userGroups.addMembers"]) {
        assert.equal(scaffold(find(key),docs).claims.effect[0].value.kind,"action",key);
    }
    const report=scaffold(find("reports.detailed"),docs);
    assert.equal(report.claims.effect[0].value.kind,"read");
    assert.equal(report.claims.repeatSafe[0].label,"unknown");
    assert.equal(scaffold(find("timeEntries.create"),docs).claims.repeatSafe[0].label,"unknown");
});
test("the document names the record at each place of a reply, also in a list and in another record",()=>{
    const recordAt=replyRecords(docs);
    for(const [operation,path,name] of [["deleteProject","response","ProjectDtoImplV1"],["getWorkspaceProjects","response[]","ProjectDtoV1"],
        ["updateProjectUserCostRate","response.memberships[]","MembershipDtoV1"],["getWorkspaceInfo","response.memberships[]","MembershipDtoV1"],
        ["getWorkspaceProjects","response",undefined],["deleteProject","response.absent.deeper[]",undefined]]) {
        assert.equal(recordAt(operation,path),name,operation+" "+path);
    }
});
test("a changed action, pointer, documented value or omitted family cannot masquerade as the same operation",()=>{
    const route=find("tasks.get");
    for(const alter of [op=>op.action="tasks.delete",op=>op.official.pointer="/paths/other",
        op=>op.claims.effect[0].value.kind="create",op=>op.claims.effect[0].evidence[0].quote="Not in the document",
        op=>delete op.claims.clears,op=>op.claims.repeatSafe=[]]) {
        const op=scaffold(route,docs);
        alter(op);
        assert.throws(()=>checkOperation(op,route,docs),/operation|effect|Quote/);
    }
    assert.throws(()=>documentedEffect("POST","Unknown new verb"),/Unclassified/);
});
