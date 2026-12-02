import { clockifyDiagnostics, createClockifyClient } from "@apet97/clockify115-sdk";

const diagnostics = clockifyDiagnostics();
console.log(`Quickstart: local diagnostics computed (readiness=${diagnostics.readiness}).`);
if (diagnostics.warnings.length > 0) {
    console.log(`Quickstart: diagnostics warnings: ${diagnostics.warnings.join("; ")}`);
}

const envApiKey = process.env.CLOCKIFY_API_KEY;
const client = createClockifyClient({
    apiKey: envApiKey && envApiKey.length > 0 ? envApiKey : "demo-key",
    ...(process.env.CLOCKIFY_BASE_URL ? { environment: process.env.CLOCKIFY_BASE_URL } : {}),
    maxRetries: 0,
});

const health = await client.health();
if (health.ok) {
    console.log("Quickstart: health check passed.");
    console.log(`Quickstart: signed in as ${health.user?.email ?? "unknown"} (${health.latencyMs}ms).`);
} else {
    console.log("Quickstart: health check did not pass (no reachable Clockify endpoint or invalid credentials).");
}
