import { describe, expect, it } from "vitest";

import { assertSafeWebhookUrl, validateWebhookUrl } from "../webhook-url.js";

describe("validateWebhookUrl", () => {
    it("accepts normal public HTTPS URLs", () => {
        expect(validateWebhookUrl("https://example.com/hook").ok).toBe(true);
        expect(validateWebhookUrl("https://hooks.example.com:8443/clockify?x=1").ok).toBe(true);
    });

    const nonHttps = [
        "http://example.com/hook",
        "ftp://example.com/hook",
        "ws://example.com/hook",
        "file:///etc/passwd",
    ];
    for (const candidate of nonHttps) {
        it(`rejects non-HTTPS scheme: ${candidate}`, () => {
            const result = validateWebhookUrl(candidate);
            expect(result.ok).toBe(false);
            if (!result.ok) expect(result.reason).toMatch(/https/i);
        });
    }

    it("rejects malformed URLs and embedded credentials", () => {
        expect(validateWebhookUrl("not a url").ok).toBe(false);
        const credentials = validateWebhookUrl("https://user:pass@example.com/hook");
        expect(credentials.ok).toBe(false);
        if (!credentials.ok) expect(credentials.reason).toMatch(/credential/i);
    });

    const blockedIpv4 = [
        "https://0.0.0.0/hook",
        "https://10.0.0.1/hook",
        "https://10.255.255.255/hook",
        "https://100.64.0.1/hook",
        "https://100.127.255.255/hook",
        "https://127.0.0.1/hook",
        "https://127.5.6.7/hook",
        "https://169.254.169.254/hook",
        "https://172.16.0.1/hook",
        "https://172.31.255.255/hook",
        "https://192.168.1.1/hook",
        "https://64.0.0.1/hook",
        "https://192.0.0.1/hook",
        "https://192.0.2.1/hook",
        "https://192.31.196.1/hook",
        "https://192.52.193.1/hook",
        "https://192.88.99.1/hook",
        "https://192.175.48.1/hook",
        "https://198.18.0.1/hook",
        "https://198.19.255.255/hook",
        "https://198.51.100.1/hook",
        "https://203.0.113.1/hook",
        "https://224.0.0.1/hook",
        "https://239.255.255.250/hook",
        "https://240.0.0.1/hook",
        "https://255.255.255.255/hook",
    ];
    for (const candidate of blockedIpv4) {
        it(`rejects non-global IPv4: ${candidate}`, () => {
            const result = validateWebhookUrl(candidate);
            expect(result.ok).toBe(false);
            if (!result.ok) {
                expect(result.reason).toMatch(
                    /private|loopback|metadata|reserved|nat|multicast|broadcast|documentation|benchmark|special-purpose/i,
                );
            }
        });
    }

    const trailingDotIpv4 = [
        "https://127.0.0.1../",
        "https://169.254.169.254../",
        "https://10.0.0.1../",
        "https://127.0.0.1。。/",
        "https://10.0.0.1%2e%2e/",
    ];
    for (const candidate of trailingDotIpv4) {
        it(`rejects trailing-dot internal IPv4: ${candidate}`, () => {
            const result = validateWebhookUrl(candidate);
            expect(result.ok).toBe(false);
            if (!result.ok) {
                expect(result.reason).toMatch(/private|loopback|metadata|reserved|nat|multicast|broadcast/i);
            }
        });
    }

    it("names the rejected host in the reason", () => {
        const result = validateWebhookUrl("https://169.254.169.254/latest/meta-data");
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.reason).toContain("169.254.169.254");
    });

    it("accepts routable public IPv4 literals", () => {
        expect(validateWebhookUrl("https://8.8.8.8/hook").ok).toBe(true);
        expect(validateWebhookUrl("https://172.32.0.1/hook").ok).toBe(true);
        expect(validateWebhookUrl("https://100.63.255.255/hook").ok).toBe(true);
        expect(validateWebhookUrl("https://192.1.2.1/hook").ok).toBe(true);
        expect(validateWebhookUrl("https://223.255.255.255/hook").ok).toBe(true);
    });

    const privateIpv6 = [
        "https://[::]/hook",
        "https://[::1]/hook",
        "https://[fc00::1]/hook",
        "https://[fd12:3456::1]/hook",
        "https://[fe80::1]/hook",
        "https://[::ffff:127.0.0.1]/hook",
        "https://[::ffff:10.0.0.1]/hook",
        "https://[::ffff:169.254.169.254]/hook",
        "https://[64:ff9b::a9fe:a9fe]/hook",
        "https://[64:ff9b::7f00:1]/hook",
        "https://[2002:a9fe:a9fe::]/hook",
        "https://[2002:7f00:1::]/hook",
        "https://[::a9fe:a9fe]/hook",
        "https://[::7f00:1]/hook",
        "https://[::ffff:0:a9fe:a9fe]/hook",
        "https://[::ffff:0:7f00:1]/hook",
        "https://[::ffff:0:169.254.169.254]/hook",
        "https://[ff02::1]/hook",
        "https://[ff0e::1]/hook",
        "https://[64:ff9b::808:808]/hook",
        "https://[2001:2::1]/hook",
        "https://[2001:db8::1]/hook",
        "https://[2002:808:808::]/hook",
        "https://[2620:4f:8000::1]/hook",
        "https://[3fff::1]/hook",
    ];
    for (const candidate of privateIpv6) {
        it(`rejects private/reserved IPv6: ${candidate}`, () => {
            const result = validateWebhookUrl(candidate);
            expect(result.ok).toBe(false);
            if (!result.ok) {
                expect(result.reason).toMatch(
                    /private|loopback|link-local|unspecified|metadata|multicast|non-global|documentation|special-purpose/i,
                );
            }
        });
    }

    it("does not misread an ordinary global IPv6 tail as embedded IPv4", () => {
        expect(validateWebhookUrl("https://[2606:4700::a9fe:a9fe]/hook").ok).toBe(true);
    });

    it("rejects translation ranges even when they embed a public IPv4 address", () => {
        expect(validateWebhookUrl("https://[2002:808:808::]/hook").ok).toBe(false);
        expect(validateWebhookUrl("https://[::808:808]/hook").ok).toBe(false);
        expect(validateWebhookUrl("https://[::ffff:0:808:808]/hook").ok).toBe(false);
        expect(validateWebhookUrl("https://[64:ff9b::808:808]/hook").ok).toBe(false);
    });

    it("allows global unicast near 6to4 but rejects non-global lookalikes", () => {
        expect(validateWebhookUrl("https://[2003:a9fe:a9fe::]/hook").ok).toBe(true);
        expect(validateWebhookUrl("https://[64:ff9c::a9fe:a9fe]/hook").ok).toBe(false);
        expect(validateWebhookUrl("https://[65:ff9b::a9fe:a9fe]/hook").ok).toBe(false);
        expect(validateWebhookUrl("https://[1::7f00:1]/hook").ok).toBe(false);
    });

    it("reports the specific reason for each special/embedded IPv6 form", () => {
        const reasonFor = (host: string) => {
            const result = validateWebhookUrl(`https://[${host}]/hook`);
            return result.ok ? "" : result.reason;
        };
        expect(reasonFor("::1")).toMatch(/loopback/);
        expect(reasonFor("::")).toMatch(/unspecified/);
        expect(reasonFor("::ffff:169.254.169.254")).toMatch(/IPv4-mapped/);
        expect(reasonFor("64:ff9b::a9fe:a9fe")).toMatch(/NAT64/);
        expect(reasonFor("2002:a9fe:a9fe::")).toMatch(/6to4/);
        expect(reasonFor("::a9fe:a9fe")).toMatch(/IPv4-compatible/);
        expect(reasonFor("::ffff:0:a9fe:a9fe")).toMatch(/IPv4-translated/);
        expect(reasonFor("ff02::1")).toMatch(/multicast/);
        expect(reasonFor("ff0e::1")).toMatch(/multicast/);
    });

    it("reports the specific reason for IPv4 multicast / reserved / broadcast", () => {
        const reasonFor = (host: string) => {
            const result = validateWebhookUrl(`https://${host}/hook`);
            return result.ok ? "" : result.reason;
        };
        expect(reasonFor("224.0.0.1")).toMatch(/multicast|reserved|broadcast/);
        expect(reasonFor("255.255.255.255")).toMatch(/multicast|reserved|broadcast/);
    });

    it("rejects deprecated IPv6 site-local literals", () => {
        expect(validateWebhookUrl("https://[2606:4700:4700::1111]/hook").ok).toBe(true);
        expect(validateWebhookUrl("https://[fec0::1]/hook")).toMatchObject({
            ok: false,
            reason: expect.stringMatching(/site-local.*fec0::\/10/i),
        });
        expect(validateWebhookUrl("https://[febf::1]/hook").ok).toBe(false);
    });

    const internalNames = [
        "https://localhost/hook",
        "https://LOCALHOST/hook",
        "https://api.localhost/hook",
        "https://local/hook",
        "https://service.local/hook",
        "https://internal/hook",
        "https://db.internal/hook",
        "https://host.internal./hook",
        "https://printer.home.arpa/hook",
        "https://lan/hook",
        "https://nas.lan/hook",
        "https://corp/hook",
        "https://intranet.corp/hook",
        "https://intranet/hook",
        "https://wiki.intranet/hook",
    ];
    for (const candidate of internalNames) {
        it(`rejects internal hostname: ${candidate}`, () => {
            const result = validateWebhookUrl(candidate);
            expect(result.ok).toBe(false);
            if (!result.ok) expect(result.reason).toMatch(/localhost|internal|home network|TLD|\.local/i);
        });
    }
});

describe("assertSafeWebhookUrl", () => {
    it("returns the normalized URL for a public HTTPS host", () => {
        const url = assertSafeWebhookUrl("https://example.com/hook");
        expect(url.protocol).toBe("https:");
        expect(url.hostname).toBe("example.com");
    });

    it("throws for an unsafe host", () => {
        expect(() => assertSafeWebhookUrl("https://10.0.0.1/hook")).toThrow(
            /private|loopback|reserved|internal/i,
        );
    });
});

describe("dot-only hosts hit the post-normalize empty-host guard (mutants 1996/1994)", () => {
    it("reports the exact empty-host reason for dot-only hosts", () => {
        expect(validateWebhookUrl("https://.")).toEqual({
            ok: false,
            reason: "webhook URL host . is not allowed: empty host",
        });
        expect(validateWebhookUrl("https://...")).toEqual({
            ok: false,
            reason: "webhook URL host ... is not allowed: empty host",
        });
        expect(validateWebhookUrl("https://%E3%80%82")).toEqual({
            ok: false,
            reason: "webhook URL host . is not allowed: empty host",
        });
    });
});

describe("uncompressed IPv6 literals parse via the no-:: arm (mutants 2215/2216 + 2167/2168)", () => {
    it("accepts a full-form 8-group IPv6 literal with no ::", () => {
        const full = validateWebhookUrl("https://[2606:4700:1:2:3:4:5:6]/hook");
        expect(full.ok).toBe(true);
        if (full.ok) expect(full.url.hostname).toBe("[2606:4700:1:2:3:4:5:6]");
    });
});

describe("validateWebhookUrl — private-IPv4 operand isolation (mutation group: private-ipv4-operands)", () => {
    const notQuiteIpv4 = [
        "https://127.0.0.1.1../hook",
        "https://10.999.0.1../hook",
        "https://10.0.0.x/hook",
        "https://10.0.0.x1/hook",
        "https://10.0.0.1x/hook",
    ];
    for (const candidate of notQuiteIpv4) {
        it(`accepts a dotted host that only LOOKS like IPv4: ${candidate}`, () => {
            expect(validateWebhookUrl(candidate).ok).toBe(true);
        });
    }

    const publicNeighbours = [
        "https://192.1.2.1/hook",
        "https://8.168.0.1/hook",
        "https://172.15.0.1/hook",
        "https://169.253.0.1/hook",
        "https://8.254.0.1/hook",
        "https://100.128.0.1/hook",
    ];
    for (const candidate of publicNeighbours) {
        it(`accepts a public IPv4 neighbour of a private band: ${candidate}`, () => {
            expect(validateWebhookUrl(candidate).ok).toBe(true);
        });
    }
});

describe("ipv6Reason unspecified-address branch pins its verbatim reason (mutants 2228/2230/2232/2233)", () => {
    it("rejects https://[::]/hook with exactly the unspecified-address reason", () => {
        expect(validateWebhookUrl("https://[::]/hook")).toEqual({
            ok: false,
            reason: "webhook URL host :: is not allowed: unspecified address (::)",
        });
    });
});

describe("ipv6Reason loopback check requires the last group to be exactly 1 (mutant 2244)", () => {
    it("routes ::2 to the IPv4-compatible decode, not the loopback branch", () => {
        expect(validateWebhookUrl("https://[::2]/hook")).toEqual({
            ok: false,
            reason:
                "webhook URL host ::2 is not allowed: IPv4-compatible IPv6 of a reserved/unspecified range (0.0.0.0/8)",
        });
    });
});

describe("invalid-URL reason string (mutant 1941)", () => {
    it("reports the exact reason including the offending candidate", () => {
        expect(validateWebhookUrl("not a url")).toEqual({
            ok: false,
            reason: "webhook URL is not a valid URL: not a url",
        });
    });
});

describe("non-https scheme reason interpolation (mutants 1950/1951/1952/1954)", () => {
    it("names the offending scheme with the trailing colon stripped", () => {
        expect(validateWebhookUrl("http://example.com/hook")).toEqual({
            ok: false,
            reason: "webhook URL must use https (got http scheme)",
        });
    });
});

describe("truncate() boundary in the invalid-URL reason (mutants 2357-2361)", () => {
    it("passes a 119-char candidate through untruncated", () => {
        const candidate = "a".repeat(119);
        expect(validateWebhookUrl(candidate)).toEqual({
            ok: false,
            reason: `webhook URL is not a valid URL: ${candidate}`,
        });
    });

    it("passes a 120-char candidate through untruncated (inclusive boundary)", () => {
        const candidate = "a".repeat(120);
        expect(validateWebhookUrl(candidate)).toEqual({
            ok: false,
            reason: `webhook URL is not a valid URL: ${candidate}`,
        });
    });

    it("truncates a 121-char candidate to 117 chars plus an ellipsis", () => {
        const candidate = "a".repeat(121);
        expect(validateWebhookUrl(candidate)).toEqual({
            ok: false,
            reason: `webhook URL is not a valid URL: ${"a".repeat(117)}...`,
        });
    });
});

describe("classifyHostname anchors internal-suffix checks at the END of the host (mutant 2006)", () => {
    it("rejects https://.localhost/x with exactly the loopback-hostname reason", () => {
        expect(validateWebhookUrl("https://.localhost/x")).toEqual({
            ok: false,
            reason: "webhook URL host .localhost is not allowed: loopback hostname",
        });
    });
});

describe("an IPv4-mapped IPv6 literal embedding a PUBLIC IPv4 is still translation space (mutants 2529/2531)", () => {
    it("rejects https://[::ffff:808:808]/hook with exactly the non-global-mapped reason", () => {
        expect(validateWebhookUrl("https://[::ffff:808:808]/hook")).toEqual({
            ok: false,
            reason: "webhook URL host ::ffff:808:808 is not allowed: non-global IPv4-mapped IPv6 range",
        });
    });
});

describe("public IPv4 neighbours of each special-purpose range stay accepted (mutants 2285-2391)", () => {
    const publicNeighbours: Array<[string, string]> = [
        ["https://64.1.0.1/hook", "kills 2285 (b === 0 -> true)"],
        ["https://64.0.1.1/hook", "kills 2287 (c === 0 -> true)"],
        ["https://192.1.0.1/hook", "kills 2298 (b === 0 -> true)"],
        ["https://192.0.1.1/hook", "kills 2300 (c === 0 -> true) and 2313 (192.0.2 arm c === 2 -> true)"],
        ["https://8.0.2.1/hook", "kills 2309 (a === 192 -> true)"],
        ["https://8.88.99.1/hook", "kills 2319/2321 (a === 192 -> true) and 2320 (&& -> ||)"],
        ["https://192.1.99.1/hook", "kills 2323 (b === 88 -> true)"],
        ["https://192.88.1.1/hook", "kills 2325 (c === 99 -> true)"],
        ["https://8.31.196.1/hook", "kills 2332 (a === 192 -> true)"],
        ["https://192.31.1.1/hook", "kills 2339 (&& -> ||) and 2342 (c === 196 -> true)"],
        ["https://192.1.196.1/hook", "kills 2340 (b === 31 -> true)"],
        ["https://192.52.1.1/hook", "kills 2345 (&& -> ||) and 2348 (c === 193 -> true)"],
        ["https://192.1.193.1/hook", "kills 2346 (b === 52 -> true)"],
        ["https://192.175.1.1/hook", "kills 2351 (&& -> ||) and 2354 (c === 48 -> true)"],
        ["https://192.1.48.1/hook", "kills 2352 (b === 175 -> true)"],
        ["https://8.18.0.1/hook", "kills 2361 (a === 198 -> true)"],
        ["https://198.1.0.1/hook", "kills 2363 (b === 18 -> true; the b === 19 twin dies the same way)"],
        ["https://8.51.100.1/hook", "kills 2372/2374 (&& -> ||) and 2373/2375 (a === 198 -> true)"],
        ["https://198.1.100.1/hook", "kills 2377 (b === 51 -> true)"],
        ["https://198.51.1.1/hook", "kills 2379 (c === 100 -> true)"],
        ["https://8.0.113.1/hook", "kills 2385/2387 (a === 203 -> true) and 2386 (&& -> ||)"],
        ["https://203.1.113.1/hook", "kills 2389 (b === 0 -> true)"],
        ["https://203.0.1.1/hook", "kills 2391 (c === 113 -> true)"],
    ];
    for (const [candidate, note] of publicNeighbours) {
        it(`accepts ${candidate} (${note})`, () => {
            expect(validateWebhookUrl(candidate).ok).toBe(true);
        });
    }
});

describe("non-global IPv6 prefix-ladder arms pin their exact rejection reasons", () => {
    const exactRejections: Array<[string, string, string]> = [
        [
            "1::2",
            "webhook URL host 1::2 is not allowed: non-global IPv6 range (outside 2000::/3)",
            "kills 2472",
        ],
        [
            "::1:808:808",
            "webhook URL host ::1:808:808 is not allowed: non-global IPv6 range (outside 2000::/3)",
            "kills 2521 (isMapped groups[5] === 0xffff -> true)",
        ],
        [
            "::1:0:808:808",
            "webhook URL host ::1:0:808:808 is not allowed: non-global IPv6 range (outside 2000::/3)",
            "kills 2540 (isTranslated groups[4] === 0xffff -> true)",
        ],
        [
            "::ffff:1:808:808",
            "webhook URL host ::ffff:1:808:808 is not allowed: non-global IPv6 range (outside 2000::/3)",
            "kills 2545 (isTranslated groups[5] === 0 -> true)",
        ],
        [
            "64:1::1",
            "webhook URL host 64:1::1 is not allowed: non-global IPv6 range (outside 2000::/3)",
            "kills 2557 (isNat64 && -> ||) and 2560 (groups[1] === 0xff9b -> true)",
        ],
        [
            "1:ff9b::1",
            "webhook URL host 1:ff9b::1 is not allowed: non-global IPv6 range (outside 2000::/3)",
            "kills 2558 (groups[0] === 0x0064 -> true)",
        ],
        [
            "64:ff9b:1:0:2:3:808:808",
            "webhook URL host 64:ff9b:1:0:2:3:808:808 is not allowed: non-global IPv6 range (outside 2000::/3)",
            "kills 2562 (slice(2, 6) every -> some)",
        ],
        [
            "64:ff9b:1:2:3:4:808:808",
            "webhook URL host 64:ff9b:1:2:3:4:808:808 is not allowed: non-global IPv6 range (outside 2000::/3)",
            "kills 2565 (slice predicate g === 0 -> true)",
        ],
        [
            "fc00::1",
            "webhook URL host fc00::1 is not allowed: private unique-local range (fc00::/7)",
            "kills 2594 (guard -> false), 2595 (|| -> &&), 2596 (0xfc arm -> false)",
        ],
        [
            "fd12:3456::1",
            "webhook URL host fd12:3456::1 is not allowed: private unique-local range (fc00::/7)",
            "kills 2598 (0xfd arm -> false)",
        ],
        [
            "fe80::1",
            "webhook URL host fe80::1 is not allowed: link-local range (fe80::/10)",
            "kills 2602 (guard -> false) and 2605 (>= 0xfe80 -> >)",
        ],
        [
            "febf::1",
            "webhook URL host febf::1 is not allowed: link-local range (fe80::/10)",
            "kills 2608 (<= 0xfebf -> <)",
        ],
        [
            "2001:1ff::1",
            "webhook URL host 2001:1ff::1 is not allowed: special-purpose IPv6 range (2001::/23)",
            "kills 2632 (groups[1] <= 0x01ff -> <)",
        ],
        [
            "4000::1",
            "webhook URL host 4000::1 is not allowed: non-global IPv6 range (outside 2000::/3)",
            "kills 2621 (first > 0x3fff -> false)",
        ],
    ];
    for (const [host, reason, note] of exactRejections) {
        it(`rejects [${host}] with its own arm's reason (${note})`, () => {
            expect(validateWebhookUrl(`https://[${host}]/hook`)).toEqual({ ok: false, reason });
        });
    }
});

describe("global-unicast IPv6 neighbours of each special-purpose arm stay accepted", () => {
    const publicNeighbours: Array<[string, string]> = [
        ["https://[2606:0:0:0:0:ffff:808:808]/hook", "kills 2518 (isMapped every -> some)"],
        ["https://[2606:0:0:0:ffff:0:808:808]/hook", "kills 2537 (isTranslated every -> some)"],
        ["https://[2000::1]/hook", "kills 2619 (first < 0x2000 -> <=)"],
        ["https://[3fff:1000::1]/hook", "kills 2622 (first > 0x3fff -> >=) and 2650 (mask === 0 -> true)"],
        [
            "https://[2606:1::1]/hook",
            "kills 2628/2629 (2001::/23 && -> ||, first === 0x2001 -> true) and 2647/2648 (3fff::/20 && -> ||, first === 0x3fff -> true)",
        ],
        [
            "https://[2001:4860::1]/hook",
            "kills 2631 (groups[1] <= 0x01ff -> true) and 2641 (groups[1] === 0x0db8 -> true)",
        ],
        ["https://[2001:200::1]/hook", "pins the inclusive /23 boundary from the public side"],
        ["https://[2606:db8::1]/hook", "kills 2638 (&& -> ||) and 2639 (first === 0x2001 -> true)"],
        ["https://[2606:4700:8000::1]/hook", "kills 2656 (second && -> ||)"],
        ["https://[2606:4f:8000::1]/hook", "kills 2657 (first === 0x2620 -> true) and 2658 (first && -> ||)"],
        ["https://[2620:1:8000::1]/hook", "kills 2659 (groups[1] === 0x004f -> true)"],
        ["https://[2620:4f:1::1]/hook", "kills 2661/2663 (groups[2] === 0x8000 -> true)"],
    ];
    for (const [candidate, note] of publicNeighbours) {
        it(`accepts ${candidate} (${note})`, () => {
            expect(validateWebhookUrl(candidate).ok).toBe(true);
        });
    }
});

describe("parser-differential candidates are rejected before parsing", () => {
    const reason =
        "webhook URL must not contain backslashes, control characters, or surrounding whitespace";
    const candidates: readonly [string, string][] = [
        ["https://example.com\\@169.254.169.254/", "backslash before userinfo"],
        ["https://example.com\\hook", "backslash in path"],
        ["https://169.254.169.254\t.example.com/", "tab inside host"],
        ["https://exa\nmple.com/", "LF inside host"],
        ["https://example.com/\rhook", "CR inside path"],
        [" https://example.com/", "leading space"],
        ["https://example.com/ ", "trailing space"],
        ["\u0000https://example.com/", "leading NUL"],
        ["https://example.com/\u001f", "trailing C0 control"],
    ];
    for (const [candidate, note] of candidates) {
        it(`rejects ${JSON.stringify(candidate)} (${note}) with the exact reason`, () => {
            expect(validateWebhookUrl(candidate)).toEqual({ ok: false, reason });
        });
    }

    it("still accepts a percent-encoded backslash-free URL with a space-free query", () => {
        expect(validateWebhookUrl("https://example.com/a%5Cb?q=1%202").ok).toBe(true);
    });

    it("rejects only LEADING/TRAILING whitespace: an interior path space is not a rewrite", () => {
        expect(validateWebhookUrl("https://example.com/a b").ok).toBe(true);
    });
});

describe("loopback aliases and internal service short names are rejected", () => {
    const loopback: readonly string[] = [
        "https://localdomain/hook",
        "https://localhost.localdomain/hook",
        "https://box.localdomain/hook",
        "https://ip6-localhost/hook",
        "https://ip6-loopback/hook",
    ];
    for (const candidate of loopback) {
        it(`rejects ${candidate} as a loopback hostname`, () => {
            const host = new URL(candidate).hostname;
            expect(validateWebhookUrl(candidate)).toEqual({
                ok: false,
                reason: `webhook URL host ${host} is not allowed: loopback hostname`,
            });
        });
    }

    const metadata: readonly string[] = ["https://metadata/computeMetadata/v1/", "https://instance-data/latest/"];
    for (const candidate of metadata) {
        it(`rejects ${candidate} as a cloud metadata hostname`, () => {
            const host = new URL(candidate).hostname;
            expect(validateWebhookUrl(candidate)).toEqual({
                ok: false,
                reason: `webhook URL host ${host} is not allowed: cloud metadata hostname`,
            });
        });
    }

    const cluster: readonly string[] = [
        "https://svc/api",
        "https://kubernetes/api",
        "https://kubernetes.default/api",
        "https://kubernetes.default.svc/api",
        "https://api.billing.svc/hook",
    ];
    for (const candidate of cluster) {
        it(`rejects ${candidate} as a cluster-internal service name`, () => {
            const host = new URL(candidate).hostname;
            expect(validateWebhookUrl(candidate)).toEqual({
                ok: false,
                reason: `webhook URL host ${host} is not allowed: cluster-internal service name`,
            });
        });
    }

    it("accepts public names that merely contain those words", () => {
        for (const candidate of [
            "https://metadata.example.com/hook",
            "https://kubernetes.io/hook",
            "https://svc.example.com/hook",
            "https://mylocaldomain.com/hook",
            "https://ip6-localhost.example.com/hook",
        ]) {
            expect(validateWebhookUrl(candidate).ok, candidate).toBe(true);
        }
    });
});
