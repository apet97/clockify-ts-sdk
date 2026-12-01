export function reportGateFailure({ label, failures, makeTarget, contractPath }) {
    console.error(`${label} failed:`);
    for (const failure of failures) console.error(`- ${failure}`);
    console.error(`re-run: make ${makeTarget}`);
    if (contractPath) console.error(`contract: ${contractPath}`);
    process.exit(1);
}

export function reportGateSuccess({ checksExecuted, makeTarget, extra }) {
    const suffix = extra ? ` (${extra})` : "";
    console.log(`${checksExecuted} checks executed, 0 failures${suffix} -- re-run: make ${makeTarget}`);
}
