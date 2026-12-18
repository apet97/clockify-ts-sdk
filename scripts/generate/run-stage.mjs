// Child entry for one stage, loaded after guard.mjs. Lower-layer outputs
// arrive on stdin; the stage's files leave on file descriptor 3.
import {readFileSync,writeSync} from "node:fs";

const [module,exportName="generate"]=process.argv.slice(2);
const {root,inputs}=JSON.parse(readFileSync(0,"utf8"));
const stage=await import(module);
const files=await stage[exportName]({root,inputs:new Map(Object.entries(inputs))});
const out=Buffer.from(JSON.stringify(Object.fromEntries(files)));
for(let at=0;at<out.length;)at+=writeSync(3,out,at,out.length-at);
