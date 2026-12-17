import { readFileSync, watchFile } from "node:fs";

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
