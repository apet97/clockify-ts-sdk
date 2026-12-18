// Checks on a complete generated file before anything is replaced.
export function checkOutput(path,text) {
    if(typeof text!=="string" || !text.length)throw new Error("empty output");
    if(!text.endsWith("\n"))throw new Error("missing final newline");
    if(path.endsWith(".json"))JSON.parse(text);
}
