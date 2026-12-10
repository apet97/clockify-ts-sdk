import { readFileSync, watchFile } from "node:fs";

// Preloaded into the MCP server (node --import) for intents that need time to pass between two calls, such as a
// confirmation that must expire. The driver writes an offset in milliseconds to AGENT_EVAL_CLOCK_FILE; Date.now()
// returns real time plus that offset. Nothing else in the server changes.

const file = process.env.AGENT_EVAL_CLOCK_FILE;
if (file) {
    let offset = 0;
    const read = () => {
        try {
            offset = Number(readFileSync(file, "utf8")) || 0;
        } catch {
            offset = 0;
        }
    };
    read();
    const realNow = Date.now;
    Date.now = () => realNow() + offset;
    watchFile(file, { interval: 100 }, read).unref();
}
