import test from "node:test";
import assert from "node:assert/strict";
import { resourceOf,splitByResource } from "./by-resource.mjs";

const op=(operation,path)=>({operation,official:"/paths/"+path.replaceAll("/","~1")+"/get"});
const use=(operation,action)=>({operation,wire:"/w",action});
const data=(undecided)=>({
    undecided,
    operations:[op("listProjects","/v1/workspaces/{workspaceId}/projects"),op("getTag","/v1/workspaces/{workspaceId}/tags/{id}"),
        op("me","/v1/user")],
    differences:[
        {pointer:"/a",action:"deviation",uses:[use("listProjects","deviation")]},
        {pointer:"/b",action:"provisional-drop",uses:[use("listProjects","provisional-drop"),use("getTag","provisional-drop")]},
        {pointer:"/c",action:"regularity",uses:[use("me","regularity")]},
        {pointer:"/d",action:"provisional-drop",uses:[use("me","provisional-drop")]},
    ],
});

test("the resource is the first literal path segment after the workspace",()=>{
    assert.equal(resourceOf("/paths/~1v1~1workspaces~1{workspaceId}~1clients~1{id}/delete"),"clients");
    assert.equal(resourceOf("/paths/~1v1~1user/get"),"user");
    assert.equal(resourceOf("/paths/~1v1~1workspaces~1{workspaceId}/get"),"workspace");
});

test("above the threshold every undecided difference is listed under each resource that uses it",()=>{
    const split=splitByResource(data(3),2);
    assert.deepEqual(Object.keys(split.resources),["projects","tags","user"]);
    assert.deepEqual(split.resources.projects.counts,{deviation:1,"provisional-drop":1});
    assert.deepEqual(split.resources.tags.differences.map(d=>[d.pointer,d.sharedWith]),[["/b",["projects"]]]);
    assert.deepEqual(split.resources.user.differences.map(d=>d.pointer),["/d"],"a decided difference is left out");
});

test("at or below the threshold there is no split, and a wrong undecided count is refused",()=>{
    assert.equal(splitByResource(data(3),3),null);
    assert.throws(()=>splitByResource(data(4),2),/Undecided count 4 but 3/);
    const unmatched=data(3);
    unmatched.differences[0].uses[0].operation="missing";
    assert.throws(()=>splitByResource(unmatched,2),/Unmatched operation missing/);
});
