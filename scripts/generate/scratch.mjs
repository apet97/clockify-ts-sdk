// Test support: a scratch checkout of C with its own copies of every source
// and generated file. Recordings and dependencies are shared read-only links.
import {execFileSync} from "node:child_process";
import {copyFileSync,mkdirSync,mkdtempSync,symlinkSync} from "node:fs";
import {tmpdir} from "node:os";
import {dirname,join} from "node:path";
import {fileURLToPath} from "node:url";

export const ROOT=fileURLToPath(new URL("../../",import.meta.url)).replace(/\/$/,"");
const SHARED=["spec/evidence","node_modules"];

export function scratchCopy(prefix="model-generate-") {
    const root=mkdtempSync(join(tmpdir(),prefix));
    const files=execFileSync("git",["ls-files","-z","--cached","--others","--exclude-standard"],{cwd:ROOT,maxBuffer:1<<28})
        .toString().split("\0").filter(Boolean);
    for(const file of files) {
        if(SHARED.some(dir=>file.startsWith(dir+"/")))continue;
        mkdirSync(dirname(join(root,file)),{recursive:true});
        try {copyFileSync(join(ROOT,file),join(root,file));}
        catch(error) {if(error.code!=="ENOENT")throw error;}
    }
    for(const dir of SHARED)symlinkSync(join(ROOT,dir),join(root,dir));
    return root;
}
