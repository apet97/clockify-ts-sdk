const GITHUB_HTTPS_URL_RE = /^https:\/\/github\.com\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?$/;
const FULL_COMMIT_SHA_RE = /^[0-9a-f]{40}$/;
const HEX_SHA256_RE = /^[0-9a-f]{64}$/;

export function ownerRepoFromUrl(repositoryUrl) {
    const match = GITHUB_HTTPS_URL_RE.exec(repositoryUrl);
    if (!match) return null;
    return `${match[1]}/${match[2]}`;
}

const PLACEHOLDER_MARKERS = [
    "todo",
    "tbd",
    "changeme",
    "change-me",
    "placeholder",
    "replace_me",
    "replaceme",
    "xxxxxxxxxx",
    "fixme",
    "<",
    ">",
];

const REQUIRED_BASE_FIELDS = [
    "repositoryUrl",
    "commit",
    "sourcePath",
    "sourceBytes",
    "sourceSha256",
    "composerPath",
    "approvedBy",
    "approvedAt",
];

const COMPOSER_PIN_FIELDS = ["composerVersion", "composerSha256"];

const ALLOWED_FIELDS = new Set([...REQUIRED_BASE_FIELDS, ...COMPOSER_PIN_FIELDS]);

function isPlainObject(value) {
    return value != null && typeof value === "object" && !Array.isArray(value);
}

function isNonEmptyString(value) {
    return typeof value === "string" && value.trim().length > 0;
}

function containsPlaceholder(value) {
    if (typeof value !== "string") return false;
    const lowered = value.toLowerCase();
    return PLACEHOLDER_MARKERS.some((marker) => lowered.includes(marker));
}

const isUsableText = (value) => isNonEmptyString(value) && !containsPlaceholder(value);

/** A string field that must be present, real, and then match its own format. */
function checkText(errors, field, value, matches, requirement) {
    if (!isNonEmptyString(value)) errors.push(`${field}: must be a non-empty string`);
    else if (containsPlaceholder(value)) errors.push(`${field}: placeholder value is not allowed`);
    else if (!matches(value)) errors.push(`${field}: ${requirement}`);
}

function checkPath(errors, field, value) {
    if (containsPlaceholder(value)) {
        errors.push(`${field}: placeholder value is not allowed`);
    } else if (!isRepoRelativeSafePath(value)) {
        errors.push(
            `${field}: must be a safe repository-relative path (no absolute path, no parent-directory traversal, no local filesystem path)`,
        );
    }
}

function isRepoRelativeSafePath(value) {
    if (!isNonEmptyString(value)) return false;
    if (/\s/.test(value)) return false;
    const normalized = value.replaceAll("\\", "/");
    if (normalized.startsWith("/")) return false;
    if (/^[A-Za-z]:/.test(normalized)) return false;
    if (normalized.startsWith("~")) return false;
    const segments = normalized.split("/");
    if (segments.some((segment) => segment === "" || segment === ".")) return false;
    if (segments.some((segment) => segment === "..")) return false;
    return true;
}

export function validateOpenApiSourceLockShape(candidate) {
    const errors = [];

    if (!isPlainObject(candidate)) {
        return ["lock must be a JSON object"];
    }

    for (const key of Object.keys(candidate)) {
        if (!ALLOWED_FIELDS.has(key)) errors.push(`unknown field: ${key}`);
    }

    for (const field of REQUIRED_BASE_FIELDS) {
        if (!(field in candidate)) errors.push(`missing required field: ${field}`);
    }

    if ("repositoryUrl" in candidate) {
        checkText(errors, "repositoryUrl", candidate.repositoryUrl, (value) => ownerRepoFromUrl(value) !== null,
            "must be an https://github.com/<owner>/<repo> URL, not a local path, non-HTTPS scheme, or non-GitHub host");
    }

    if ("commit" in candidate) {
        checkText(errors, "commit", candidate.commit, (value) => FULL_COMMIT_SHA_RE.test(value),
            "must be a full 40-character lowercase hex commit SHA, never a branch name (main), a tag, or a short SHA");
    }

    if ("sourcePath" in candidate) checkPath(errors, "sourcePath", candidate.sourcePath);

    if ("sourceBytes" in candidate) {
        const value = candidate.sourceBytes;
        if (!Number.isInteger(value) || value < 1) {
            errors.push("sourceBytes: must be a positive integer");
        }
    }

    if ("sourceSha256" in candidate) {
        checkText(errors, "sourceSha256", candidate.sourceSha256, (value) => HEX_SHA256_RE.test(value),
            "must be a 64-character lowercase hex SHA-256 digest");
    }

    if ("composerPath" in candidate) checkPath(errors, "composerPath", candidate.composerPath);

    const hasComposerSha = "composerSha256" in candidate;
    const hasComposerVersion = "composerVersion" in candidate;

    if (hasComposerSha && hasComposerVersion) {
        errors.push("composer: supply either composerVersion or composerSha256, not both");
    } else if (!hasComposerSha && !hasComposerVersion) {
        errors.push("composer: must supply exactly one of composerVersion or composerSha256");
    }

    if (hasComposerSha && !(isUsableText(candidate.composerSha256) && HEX_SHA256_RE.test(candidate.composerSha256))) {
        errors.push("composerSha256: must be a 64-character lowercase hex SHA-256 digest");
    }
    if (hasComposerVersion && !isUsableText(candidate.composerVersion)) {
        errors.push("composerVersion: must be a non-empty, non-placeholder string");
    }
    if ("approvedBy" in candidate && !isUsableText(candidate.approvedBy)) {
        errors.push("approvedBy: must be a non-empty, non-placeholder string");
    }
    if ("approvedAt" in candidate &&
        !(isUsableText(candidate.approvedAt) && !Number.isNaN(Date.parse(candidate.approvedAt)))) {
        errors.push("approvedAt: must be a parseable ISO-8601 date-time string");
    }

    return errors;
}
