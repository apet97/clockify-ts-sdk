// Print the citation of one source line for spec/model/policies.json. A citation holds the
// sha256 of the line's trimmed text, not its number, so it survives the line moving.
//   npm run model:cite -- <C|A> <file> <line>
import {resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {source,sourceHash} from "./policies.mjs";

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
    const [repo,file,at]=process.argv.slice(2);
    const line=Number(at);
    const text=["C","A"].includes(repo) && file && Number.isInteger(line) && line>0?source(repo,file):undefined;
    const raw=typeof text==="string"?text.split(/\r?\n/)[line-1]:undefined;
    if(raw===undefined || !/\w/.test(raw)) {
        console.error(raw===undefined?"Usage: npm run model:cite -- <C|A> <file> <line>, naming an existing line of a readable file.":
            "Line "+line+" of "+repo+"/"+file+" has no word character and cannot be cited.");
        process.exitCode=2;
    } else {
        console.log(raw.trim());
        console.log(JSON.stringify({repo,file,hash:sourceHash(raw)}));
    }
}
