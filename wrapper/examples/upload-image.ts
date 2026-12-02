import { createClockifyClient, ClockifyApiError } from "@apet97/clockify115-sdk";

const apiKey = process.env.CLOCKIFY_API_KEY;
if (!apiKey) {
    console.error("Set CLOCKIFY_API_KEY to run this example.");
    process.exit(1);
}

const client = createClockifyClient({ apiKey });

const tinyPng = new Blob([new Uint8Array([0x89])], { type: "image/png" });

try {
    const uploaded = await client.files.uploadImage({ file: tinyPng });
    console.log("Uploaded:", JSON.stringify(uploaded));
} catch (err) {
    if (err instanceof ClockifyApiError) {
        console.error(`Clockify API failed [${err.statusCode}]:`, err.body);
    } else {
        console.error("Unexpected error:", err);
    }
    process.exit(1);
}
