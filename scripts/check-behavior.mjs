// Parse arguments before loading any evidence, even for a failed --check.
const [command,...args]=process.argv.slice(2);
const commands=new Map([
    ["model:check",["",()=>import("./model/check.mjs")]],
    ["model:evidence",["[-- --check]",()=>import("./model/audit.mjs")]],
    ["model:explain",["-- <operation or claim>",()=>import("./model/explain.mjs")]],
    ["spec:decompose",["[-- --check]",()=>import("./spec/run.mjs")]],
]);
const [usage,load]=commands.get(command)??[];
const valid=command==="model:explain"?args.length===1 && args[0].trim() && !args[0].startsWith("-"):
    !args.length || usage && args.length===1 && args[0]==="--check";

if(!load || !valid) {
    console.error(load?("Usage: npm run "+command+" "+usage).trim():"Usage: npm run proofs");
    process.exitCode=2;
} else {
    try {
        const module=await load();
        await module.run(args[0]);
    } catch(error) {
        const missing=error.syscall || ["ERR_MODULE_NOT_FOUND","ENOENT","EACCES","ENOTDIR"].includes(error.code);
        const message=error instanceof SyntaxError?"Unreadable JSON or module":error.message;
        const fix=missing?"Restore the required input and retry.":"Correct the input or cited evidence and rerun.";
        console.error(command+" — "+message.replace(/\s+/g," ")+" "+fix);
        process.exitCode=missing?2:1;
    }
}
