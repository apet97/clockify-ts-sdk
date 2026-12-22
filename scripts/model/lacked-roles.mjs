// The role that a key was named after and did not have on the day of a recording. spec/evidence/live-agreement.json says it once, as
// `lacked` beside the reason that shows it. The rows with that label are no answers of the role, and nothing says whose answers they are.
import {readFileSync} from "node:fs";

const FOLDER="spec/evidence/recordings/";
let recorded;
const agreement=()=>recorded??=JSON.parse(readFileSync(new URL("../../spec/evidence/live-agreement.json",import.meta.url),"utf8"));

/** Whether the key of these rows lacked the role of their label. `file` is the path of the recording. */
export const lackedRole=(file,role,{reasons=[]}=agreement())=>
    reasons.some(({lacked,recordings})=>lacked!==undefined&&lacked===role&&recordings.some(name=>file===FOLDER+name));
