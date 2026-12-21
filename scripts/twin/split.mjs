// The held-out split of the measured recordings: one session (file) in four, by a fixed hash of the file name.
// twin:measured reports it apart. The binding rules and MISSING_ID_REFUSALS never read it. EMPTY_BODY_REFUSALS and
// the behaviour-model claims (OUTCOMES and the rest) predate the split and are built from every recording, held-out
// included, so the held-out score is not a fully unseen one.
import { createHash } from "node:crypto";

export const splitOf = file => createHash("sha256").update(file.split("/").pop()).digest()[0] % 4 === 0 ? "held-out" : "tuning";
