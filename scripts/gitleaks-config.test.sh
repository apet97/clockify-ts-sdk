#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
config="${repo_root}/.gitleaks.toml"

if ! command -v gitleaks >/dev/null 2>&1; then
    echo "gitleaks-config.test: BLOCKED — gitleaks is not on PATH. Install it, then re-run." >&2
    exit 1
fi

work="$(mktemp -d)"
trap 'rm -rf "${work}"' EXIT

failures=0

count_findings() {
    local target="$1" report="${work}/report.json"
    rm -f "${report}"
    gitleaks dir --no-banner --redact --exit-code 0 -c "${config}" \
        -f json -r "${report}" "${target}" >/dev/null 2>&1 || true
    if [[ -s "${report}" ]]; then
        python3 -c "import json,sys; print(len(json.load(open(sys.argv[1]))))" "${report}"
    else
        echo 0
    fi
}

expect() {
    local label="$1" want="$2" target="$3"
    local got
    got="$(count_findings "${target}")"
    if [[ "${want}" == "quiet" && "${got}" -ne 0 ]]; then
        echo "FAIL ${label}: expected no findings, got ${got}" >&2
        failures=$((failures + 1))
    elif [[ "${want}" == "reported" && "${got}" -eq 0 ]]; then
        echo "FAIL ${label}: expected a finding, got none" >&2
        failures=$((failures + 1))
    else
        echo "ok   ${label}"
    fi
}

hex="$(python3 -c 'import secrets; print(secrets.token_hex(32))')"
ghp="ghp_$(python3 -c 'import secrets,string; a=string.ascii_letters+string.digits; print("".join(secrets.choice(a) for _ in range(36)))')"

mkdir -p "${work}/spec/evidence"
printf '{"h": "%s"}\n' "${hex}" >"${work}/spec/evidence/live-evidence-currentness.json"
expect "digest inside an attestation file is quiet" quiet "${work}/spec/evidence/live-evidence-currentness.json"

mkdir -p "${work}/docs"
printf '{"h": "%s"}\n' "${hex}" >"${work}/docs/live-evidence-currentness.json"
expect "digest in the historical attestation path is quiet" quiet "${work}/docs/live-evidence-currentness.json"

printf 'CLOCKIFY_API_KEY=%s\n' "${hex}" >"${work}/leak.env"
expect "same digest as a credential elsewhere is reported" reported "${work}/leak.env"

printf '{"t": "%s"}\n' "${ghp}" >"${work}/spec/evidence/neighbour.json"
expect "secret in a file beside an attestation file is reported" reported "${work}/spec/evidence/neighbour.json"

api_key="$(python3 -c 'import base64,uuid; print(base64.b64encode(str(uuid.uuid4()).encode()).decode())')"
printf 'x-api-key: %s\n' "${api_key}" >"${work}/header.txt"
expect "base64-of-UUID API key in a header dump is reported" reported "${work}/header.txt"

jwt="$(python3 -c '
import base64, json, secrets
def seg(o): return base64.urlsafe_b64encode(json.dumps(o).encode()).decode().rstrip("=")
print(seg({"alg":"RS256","typ":"JWT"}) + "." + seg({"sub":secrets.token_hex(8)}) + "." + secrets.token_urlsafe(32))
')"
printf 'X-Addon-Token: %s\n' "${jwt}" >"${work}/addon.txt"
expect "JWT add-on token is reported" reported "${work}/addon.txt"

printf 'const c = createClockifyClient({ apiKey: "drift-check" });\n' >"${work}/short.mjs"
expect "short placeholder key stays quiet" quiet "${work}/short.mjs"

mkdir -p "${work}/spec/model"
inputs="\"inputs\":{\"spec/model/policies.json\":\"${hex}\",\"spec/model/operations/patchWebhookIdToken.json\":\"${hex}\"},"
printf '{\n%s\n}\n' "${inputs}" >"${work}/spec/model/behavior-model.json"
expect "behaviour model input digests under a Token file name are quiet" quiet "${work}/spec/model/behavior-model.json"

printf '{\n%s\n"apiToken": "%s"\n}\n' "${inputs}" "${hex}" >"${work}/spec/model/beside.json"
expect "token digest on the line after the input digests is reported" reported "${work}/spec/model/beside.json"

printf '{\n%s\n}\n' "${inputs/\},/,\"spec/x\":\"${ghp}\"\},}" >"${work}/spec/model/mixed.json"
expect "secret appended to the input-digest line is reported" reported "${work}/spec/model/mixed.json"

mkdir -p "${work}/scripts/twin"
printf '{\n  "spec/evidence/recordings/addon-token.json": "%s",\n  "spec/model/shared.json": "%s"\n}\n' "${hex}" "${hex}" >"${work}/scripts/twin/baseline-inputs.json"
expect "one spec path to digest pair per line is quiet" quiet "${work}/scripts/twin/baseline-inputs.json"

printf '{\n  "spec/x.json": "%s", "addonToken": "%s"\n}\n' "${hex}" "${hex}" >"${work}/scripts/twin/two-on-a-line.json"
expect "a token beside a digest pair on one line is reported" reported "${work}/scripts/twin/two-on-a-line.json"

if [[ "${failures}" -gt 0 ]]; then
    echo "gitleaks-config.test: ${failures} failure(s)" >&2
    exit 1
fi
echo "gitleaks-config.test: all cases pass"
