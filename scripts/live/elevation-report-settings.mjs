import { failRun, runElevation } from "./elevation.mjs";

const phase = process.argv[2];
if (!["before", "after"].includes(phase)) throw new Error("expected_before_or_after");
await runElevation("reports", phase, async ({ workspace, last }) => {
    const currencies = workspace.currencies ?? [];
    if (currencies.length !== 1 || currencies[0].code !== "USD" || currencies[0].isDefault !== true) {
        throw new Error("verify_workspace_currencies");
    }
    last().observed = "one-default-usd";
    console.info("One currency, USD, verified as default.");
}).catch(failRun);
