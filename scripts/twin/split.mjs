// The held-out split of the measured recordings: one session (file) in four, by a fixed hash of the file name.
// twin:measured reports it apart, and nothing learned from recordings (binding rules, twin tables) may read it.
import { createHash } from "node:crypto";

export const splitOf = file => createHash("sha256").update(file.split("/").pop()).digest()[0] % 4 === 0 ? "held-out" : "tuning";
