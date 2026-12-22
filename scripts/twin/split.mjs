// The held-out split of the measured recordings: one session (file) in four, by a fixed hash of the file name.
// twin:measured reports it apart. The binding rules and MISSING_ID_REFUSALS never read it. EMPTY_BODY_REFUSALS and
// the behaviour-model claims (OUTCOMES and the rest) predate the split and are built from every recording, held-out
// included, so the held-out score is not a fully unseen one. The recorder chose the names of most live-*.json files so
// that they are not held out, because each was made to answer a question. The few that are held out are no sample.
import { createHash } from "node:crypto";

export const splitOf = file => createHash("sha256").update(file.split("/").pop()).digest()[0] % 4 === 0 ? "held-out" : "tuning";
