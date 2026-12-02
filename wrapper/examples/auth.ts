import { createClockifyClient } from "@apet97/clockify115-sdk";

const envApiKey = process.env.CLOCKIFY_API_KEY;
const personal = createClockifyClient({
    apiKey: envApiKey && envApiKey.length > 0 ? envApiKey : "key-from-clockify-profile",
});

const addon = createClockifyClient({
    addonToken: process.env.CLOCKIFY_ADDON_TOKEN ?? "token-from-install-jwt",
});

const rotating = createClockifyClient({
    apiKey: () => loadFromSecretManager(),
});

function loadFromSecretManager(): string {
    const key = process.env.CLOCKIFY_API_KEY;
    return key && key.length > 0 ? key : "fresh-token-each-call";
}

import { ClockifyApiClient } from "@apet97/clockify115-sdk";

const noAuth = new ClockifyApiClient({
    auth: false,
});

console.log("constructed all four client variants:", {
    personal: typeof personal.tags,
    addon: typeof addon.tags,
    rotating: typeof rotating.tags,
    noAuth: typeof noAuth.tags,
});
