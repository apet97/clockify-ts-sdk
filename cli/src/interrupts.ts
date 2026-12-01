import { constants } from "node:os";

const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

export const signalExitCode = (signal: NodeJS.Signals): number => 128 + constants.signals[signal];

export interface Interrupts {
    exitCode: () => number | undefined;
    release: () => void;
}

export function watchInterrupts(onStop: () => void, onQuit: () => void): Interrupts {
    let exitCode: number | undefined;
    const release = () => {
        for (const signal of SIGNALS) process.off(signal, handle);
    };
    const handle = (signal: NodeJS.Signals) => {
        if (exitCode === undefined) {
            exitCode = signalExitCode(signal);
            onStop();
        } else if (signal !== "SIGHUP") {
            release();
            onQuit();
        }
    };
    for (const signal of SIGNALS) process.on(signal, handle);
    return { exitCode: () => exitCode, release };
}
