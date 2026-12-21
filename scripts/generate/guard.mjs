// Preloaded with --import into every generation stage. It enforces the layer
// rules at the real boundaries: ESM and CommonJS module loading, file reads
// and writes through node:fs, and child processes. A stage returns its files;
// it never writes into the checkout and reads only its declared inputs.
import fs from "node:fs";
import childProcess from "node:child_process";
import * as nodeModule from "node:module";
import {isMainThread} from "node:worker_threads";
import {fileURLToPath} from "node:url";
import {basename,dirname,isAbsolute,join,relative,resolve,sep} from "node:path";

const policy=JSON.parse(process.env.MODEL_GENERATE_GUARD??"null");
if(!policy)throw new Error("generation guard loaded without a stage policy");
const {root,stage,read,code,list=[],outputs,aliases={}}=policy;
const self=fileURLToPath(import.meta.url);

class LayerViolation extends Error {}
LayerViolation.prototype.name="LayerViolation";

// The ESM loader names modules by their real path, so a checkout reached
// through a link (macOS /var and /tmp are links into /private) is matched by
// its real path too. A path is resolved through its deepest existing folder.
const realpath=fs.realpathSync.native;
const realRoot=realpath(root);
function canonical(path) {
    const rest=[];
    for(let dir=path;;) {
        try {return join(realpath(dir),...rest);}
        catch {
            const parent=dirname(dir);
            if(parent===dir)return path;
            rest.unshift(basename(dir));
            dir=parent;
        }
    }
}
// A linked folder inside the checkout keeps its checkout name, so module
// resolution through the real path cannot step around the rules.
function inside(path,base) {
    for(const [target,name] of Object.entries(aliases)) {
        if(path===target || path.startsWith(target+sep))path=join(base,name,path.slice(target.length));
    }
    const rel=relative(base,path);
    return rel===""?".":rel.startsWith("..") || isAbsolute(rel)?undefined:rel.split(sep).join("/");
}
function within(file) {
    const path=resolve(String(file));
    return inside(canonical(path),realRoot)??inside(path,root);
}
const matches=(rel,entries)=>entries.some(entry=>entry.endsWith("/")?rel.startsWith(entry) || rel+"/"===entry:rel===entry);
function owner(rel) {
    for(const [name,owned] of Object.entries(outputs))if(matches(rel,owned))return name;
}
function fail(kind,rel) {
    const by=owner(rel);
    // Maintainer aid for declaring a new stage's inputs: report, then refuse at the end.
    if(process.env.MODEL_GENERATE_TRACE==="1") {
        process.stderr.write("TRACE "+kind+" "+rel+(by?" owned by "+by:"")+"\n");
        return;
    }
    const why=by===stage?"its own prior output":by?"the output of stage "+by:"an undeclared input";
    throw new LayerViolation("stage "+stage+": "+kind+" of "+rel+" is refused ("+why+"). "+
        "Pass lower-layer outputs in memory and declare layer-0 inputs in scripts/generate/stages.mjs.");
}

// Directory listings of a declared folder or of an ancestor of one are reads.
function checkRead(file,{listing=false,module=false}={}) {
    if(typeof file==="number")return;
    const path=file instanceof URL?fileURLToPath(file):Buffer.isBuffer(file)?file.toString():String(file);
    const rel=within(path);
    if(rel===undefined || rel.startsWith("node_modules/") || rel.includes("/node_modules/"))return;
    if(path===self)return;
    if(matches(rel,read))return;
    // A listing reveals names only, as the recording registry needs.
    if(listing && (list.includes(rel+"/") || read.some(entry=>entry.startsWith(rel==="."?"":rel+"/"))))return;
    // Module loaders read code through node:fs as well. Code outside the
    // declared code roots, and any generated module, stays refused.
    if(!listing && /\.[cm]?js$/.test(rel) && matches(rel,code) && !owner(rel))return;
    fail(module?"import":listing?"listing":"read",rel);
}
function checkWrite(file) {
    if(typeof file==="number")return;
    const path=file instanceof URL?fileURLToPath(file):String(file);
    const rel=within(path);
    if(rel!==undefined)throw new LayerViolation("stage "+stage+": write to "+rel+
        " is refused. A stage returns its files; only the pipeline replaces outputs.");
}

const reads=["readFileSync","readFile","createReadStream"];
const lists=["readdirSync","readdir","opendirSync","opendir"];
const writes=["writeFileSync","writeFile","appendFileSync","appendFile","createWriteStream","mkdirSync","mkdir",
    "rmSync","rm","rmdirSync","rmdir","unlinkSync","unlink","renameSync","rename","copyFileSync","copyFile",
    "cpSync","cp","symlinkSync","symlink","linkSync","link","truncateSync","truncate","mkdtempSync","mkdtemp",
    "utimesSync","utimes","chmodSync","chmod"];
function wrap(api,key,check) {
    const original=api[key];
    if(typeof original!=="function")return;
    api[key]=function(file,...args) {check(file,args);return original.call(this,file,...args);};
}
const opened=(file,[flags])=>{
    const mode=typeof flags==="number"?(flags&(fs.constants.O_WRONLY|fs.constants.O_RDWR))?"w":"r":String(flags??"r");
    if(/[wa+]/.test(mode))checkWrite(file); else checkRead(file);
};
for(const api of [fs,fs.promises]) {
    for(const key of reads)wrap(api,key,file=>checkRead(file));
    for(const key of lists)wrap(api,key,file=>checkRead(file,{listing:true}));
    for(const key of writes)wrap(api,key,file=>checkWrite(file));
    wrap(api,api===fs?"openSync":"open",opened);
    if(api===fs)wrap(api,"open",opened);
}
// Rename and copy also name a destination.
for(const api of [fs,fs.promises])for(const key of ["renameSync","rename","copyFileSync","copyFile","cpSync","cp"]) {
    const original=api[key];
    if(typeof original==="function")api[key]=function(from,to,...args) {checkWrite(to);return original.call(this,from,to,...args);};
}
nodeModule.syncBuiltinESMExports();

// One hook serves import, import() and require, including JSON modules.
// registerHooks arrived in Node 22.15; on older supported releases the same
// check runs as an off-thread loader hook, which this module also exports.
// That loader thread loads this file again, so only the main thread registers.
export function load(url,context,next) {
    if(url.startsWith("file:"))checkRead(new URL(url),{module:true});
    return next(url,context);
}
if(typeof nodeModule.registerHooks==="function")nodeModule.registerHooks({load});
else if(isMainThread)nodeModule.register(import.meta.url);

// A child inherits the same stage policy. Only Node itself may be started,
// so no other program can read around the guard.
const inherit=options=>{
    const env={...(options?.env??process.env)};
    const flag="--import="+JSON.stringify(self).slice(1,-1);
    env.NODE_OPTIONS=[env.NODE_OPTIONS,flag].filter(Boolean).join(" ");
    env.MODEL_GENERATE_GUARD=process.env.MODEL_GENERATE_GUARD;
    return {...options,env};
};
for(const key of ["spawn","spawnSync","execFile","execFileSync","fork"]) {
    const original=childProcess[key];
    childProcess[key]=function(command,args,options) {
        const program=key==="fork"?process.execPath:command;
        if(program!==process.execPath)throw new LayerViolation("stage "+stage+": child process "+program+
            " is refused. Only Node can run under the generation guard.");
        if(!Array.isArray(args))return original.call(this,command,inherit(args));
        return original.call(this,command,args,inherit(options));
    };
}
for(const key of ["exec","execSync"])childProcess[key]=()=>{
    throw new LayerViolation("stage "+stage+": a shell command is refused under the generation guard.");
};
nodeModule.syncBuiltinESMExports();
