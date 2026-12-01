import { fstatSync, writeSync } from "node:fs";

let abandonedWrites = 0;

export const outputWasAbandoned = (): boolean => abandonedWrites > 0;

export function writeLine(line: string, abandoned?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        const abandon = () => {
            abandonedWrites += 1;
            reject(new Error("nothing reads the output"));
        };
        if (abandoned?.aborted) {
            abandon();
            return;
        }
        abandoned?.addEventListener("abort", abandon);
        process.stdout.write(`${line}\n`, (err) => {
            abandoned?.removeEventListener("abort", abandon);
            if (err) reject(err);
            else resolve();
        });
    });
}

export function writeFilesInFull(): void {
    const { fd } = process.stdout;
    if (!fstatSync(fd).isFile()) return;
    process.stdout._write = (chunk: Buffer, _encoding, done) => {
        try {
            for (let rest = chunk; rest.length > 0; ) rest = rest.subarray(writeSync(fd, rest));
            done();
        } catch (err) {
            done(err as Error);
        }
    };
}
