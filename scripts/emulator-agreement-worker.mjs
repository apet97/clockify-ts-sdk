// One replay thread of scripts/emulator-agreement.mjs. It gets the name of a recording and answers with its scored rows.
import { parentPort, workerData } from "node:worker_threads";

import { recordingReplay } from "./emulator-agreement.mjs";

const replay = recordingReplay(await import("../testkit/emulator.mjs"), workerData);
parentPort.on("message", async (file) => {
    try {
        parentPort.postMessage({ file, rows: await replay(file) });
    } catch (error) {
        parentPort.postMessage({ file, error: { name: error.constructor.name, message: error.message } });
    }
});
