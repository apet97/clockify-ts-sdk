// Read pinned history without a working copy. Every reproducer of the frozen
// migration comparison goes through these helpers, so a missing commit is
// reported as "could not run" rather than as a failed comparison.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, lstatSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ROOT } from "../../official-openapi-report.mjs";

export class CouldNotRun extends Error {
    constructor(message,options) {
        super(message,options);
        this.name="CouldNotRun";
    }
}

export const sha256 = data => createHash("sha256").update(data).digest("hex");

export function commit(rev,repo=ROOT) {
    try {
        const value=execFileSync("git",["-C",repo,"rev-parse","--verify",rev+"^{commit}"],
            {encoding:"utf8",stdio:["ignore","pipe","ignore"]}).trim();
        if (!/^[0-9a-f]{40}$/.test(value)) throw new Error("Unexpected revision "+value);
        return value;
    } catch (error) {
        throw new CouldNotRun("Pinned commit "+rev+" is not available in "+repo+
            ". Fetch the full history (not a shallow clone) and rerun.",{cause:error});
    }
}

export function blob(rev,name,repo=ROOT) {
    const full=commit(rev,repo);
    try {
        return execFileSync("git",["-C",repo,"show",full+":"+name],
            {maxBuffer:64*1024*1024,stdio:["ignore","pipe","ignore"]});
    } catch (error) {
        throw new CouldNotRun("File "+name+" is missing at "+full,{cause:error});
    }
}

// Export a pinned tree into a fresh folder. The checkout of the caller is
// never touched, and no Git metadata is written.
export function exportTree(rev,repo=ROOT,parent=tmpdir()) {
    const full=commit(rev,repo);
    mkdirSync(parent,{recursive:true});
    const dir=mkdtempSync(join(parent,"pinned-"+full.slice(0,8)+"-"));
    const archive=execFileSync("git",["-C",repo,"archive","--format=tar",full],{maxBuffer:512*1024*1024});
    execFileSync("tar",["-x","-C",dir],{input:archive});
    return {dir,commit:full};
}

// Same order and format as the Python manifest used to freeze the tree:
// sorted by path components, files only, symlinks refused.
export function manifest(base,folders) {
    const out=[];
    for (const folder of folders) {
        const entries=[];
        const walk=parts=>{
            const at=resolve(base,...parts);
            for (const name of readdirSync(at).sort()) {
                const info=lstatSync(join(at,name));
                if (info.isSymbolicLink()) throw new Error("Symlink in generated tree "+[...parts,name].join("/"));
                if (info.isDirectory()) walk([...parts,name]);
                else if (info.isFile()) {
                    const data=readFileSync(join(at,name));
                    entries.push({path:[...parts,name].join("/"),bytes:data.length,sha256:sha256(data)});
                }
            }
        };
        walk(folder.split("/"));
        if (!entries.length) throw new Error("Empty generated tree "+folder);
        entries.sort((a,b)=>compareParts(a.path,b.path));
        out.push(...entries);
    }
    return out;
}

function compareParts(a,b) {
    const x=a.split("/"),y=b.split("/");
    for (let i=0;i<Math.min(x.length,y.length);i++) {
        if (x[i]!==y[i]) return x[i]<y[i]?-1:1;
    }
    return x.length-y.length;
}

export const manifestText = entries => JSON.stringify(entries,null,2)+"\n";

// Differences between two manifests by relative path: an unexpected file,
// a deleted file and a changed file are each reported by name.
export function compareManifests(expected,actual) {
    const a=new Map(expected.map(e=>[e.path,e])),b=new Map(actual.map(e=>[e.path,e]));
    const added=[...b.keys()].filter(k=>!a.has(k)).sort();
    const removed=[...a.keys()].filter(k=>!b.has(k)).sort();
    const changed=[...a.keys()].filter(k=>b.has(k) && (a.get(k).sha256!==b.get(k).sha256 || a.get(k).bytes!==b.get(k).bytes)).sort();
    return {added,removed,changed,same:!added.length && !removed.length && !changed.length};
}
