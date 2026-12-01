export function blankComments(text) {
    const out = text.split("");
    let state = "code";
    const templateStack = [];
    for (let i = 0; i < text.length; i += 1) {
        const ch = text[i];
        const next = text[i + 1];
        if (state === "code") {
            if (ch === "/" && next === "/") {
                state = "line";
                out[i] = " ";
            } else if (ch === "/" && next === "*") {
                state = "block";
                out[i] = " ";
            } else if (ch === '"') {
                state = "double";
            } else if (ch === "'") {
                state = "single";
            } else if (ch === "`") {
                state = "template";
            } else if (templateStack.length > 0 && ch === "{") {
                templateStack[templateStack.length - 1] += 1;
            } else if (templateStack.length > 0 && ch === "}") {
                templateStack[templateStack.length - 1] -= 1;
                if (templateStack[templateStack.length - 1] === 0) {
                    templateStack.pop();
                    state = "template";
                }
            }
        } else if (state === "line") {
            if (ch === "\n") state = "code";
            else out[i] = " ";
        } else if (state === "block") {
            if (ch === "*" && next === "/") {
                out[i] = " ";
                out[i + 1] = " ";
                i += 1;
                state = "code";
            } else if (ch !== "\n") {
                out[i] = " ";
            }
        } else if (state === "double" || state === "single") {
            if (ch === "\\") i += 1;
            else if (ch === (state === "double" ? '"' : "'")) state = "code";
            else if (ch === "\n") state = "code";
        } else if (state === "template") {
            if (ch === "\\") i += 1;
            else if (ch === "`") state = "code";
            else if (ch === "$" && next === "{") {
                templateStack.push(1);
                i += 1;
                state = "code";
            }
        }
    }
    return out.join("");
}

export function forbiddenMarkerFindings(text, markers) {
    const findings = [];
    const blanked = blankComments(text);
    const lines = blanked.split("\n");
    for (const marker of markers) {
        if (typeof marker !== "string" || marker.length === 0) continue;
        for (let index = 0; index < lines.length; index += 1) {
            if (lines[index].includes(marker)) {
                findings.push({ marker, line: index + 1 });
            }
        }
    }
    return findings;
}
