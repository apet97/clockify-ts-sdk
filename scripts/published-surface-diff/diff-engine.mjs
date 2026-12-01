const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)$/;

export function parseSemver(version) {
    const match = SEMVER_RE.exec(String(version ?? ""));
    if (!match) {
        throw new Error(`parseSemver: not a clean "X.Y.Z" version: ${JSON.stringify(version)}`);
    }
    const [, major, minor, patch] = match;
    return { major: Number(major), minor: Number(minor), patch: Number(patch) };
}

export function deriveBumpClass(publishedVersion, candidateVersion) {
    const p = parseSemver(publishedVersion);
    const c = parseSemver(candidateVersion);
    if (c.major > p.major) return "major";
    if (c.major < p.major) return "downgrade";
    if (c.minor > p.minor) return "minor";
    if (c.minor < p.minor) return "downgrade";
    if (c.patch > p.patch) return "patch";
    if (c.patch < p.patch) return "downgrade";
    return "none";
}

export function diffItems(publishedItems, candidateItems) {
    const publishedSet = new Set(publishedItems);
    const candidateSet = new Set(candidateItems);
    const added = [...candidateSet].filter((item) => !publishedSet.has(item)).sort();
    const removed = [...publishedSet].filter((item) => !candidateSet.has(item)).sort();
    return { added, removed };
}

export function evaluatePolicy({ bumpClass, deltas }) {
    const violations = [];

    if (bumpClass === "downgrade") {
        violations.push(
            "candidate version is lower than (or precedes) the published version -- refusing to evaluate a downgrade.",
        );
    }

    for (const delta of deltas) {
        const { module, kind, added, removed } = delta;
        const label = `${module}/${kind}`;
        if (bumpClass === "none" && (added.length > 0 || removed.length > 0)) {
            violations.push(
                `${label}: candidate version equals the published version but the surface differs ` +
                    `(added: [${added.join(", ")}], removed: [${removed.join(", ")}]). ` +
                    "The version must move forward whenever the surface changes.",
            );
        } else if (bumpClass === "patch") {
            if (removed.length > 0) {
                violations.push(`${label}: patch bump removes [${removed.join(", ")}] -- requires a major bump.`);
            }
            if (added.length > 0) {
                violations.push(`${label}: patch bump adds [${added.join(", ")}] -- requires at least a minor bump.`);
            }
        } else if (bumpClass === "minor" && removed.length > 0) {
            violations.push(`${label}: minor bump removes [${removed.join(", ")}] -- requires a major bump.`);
        }
    }

    return { blocked: violations.length > 0, bumpClass, violations };
}
