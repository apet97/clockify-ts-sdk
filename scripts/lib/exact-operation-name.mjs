import { createHash } from "node:crypto";

export function exactOperationName(sdk) {
    const suffix = sdk
        .slice("client.".length)
        .replaceAll(".", "_")
        .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
        .toLowerCase();
    let name = "clockify_api_" + suffix;
    if (name.length > 60)
        name = name.slice(0, 51) + "_" + createHash("sha256").update(name).digest("hex").slice(0, 8);
    return name;
}
