import { constants } from "node:os";

const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
const UNREAD_OUTPUT_MS = 1000;

export const signalExitCode = (signal: NodeJS.Signals): number => 128 + constants.signals[signal];

export interface Interrupts {
    exitCode: () => number | undefined;
    abandoned: AbortSignal;
    release: () => void;
}

export function watchInterrupts(onStop: () => void, onQuit: () => void): Interrupts {
    let exitCode: number | undefined;
    const abandoned = new AbortController();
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
            setTimeout(() => {
                abandoned.abort();
            }, UNREAD_OUTPUT_MS).unref();
        }
    };
    for (const signal of SIGNALS) process.on(signal, handle);
    return { exitCode: () => exitCode, abandoned: abandoned.signal, release };
}
