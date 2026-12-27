import { describe, expect, it } from "vitest";
import { evaluateAirbnbEmailAuthenticity, type AirbnbEmailAuthInput } from "../airbnb-email-auth";

function baseDirect(overrides: Partial<AirbnbEmailAuthInput> = {}): AirbnbEmailAuthInput {
  return {
    mode: "direct",
    fromAddress: "Airbnb <automated@airbnb.com>",
    returnPath: "<automated@airbnb.com>",
    authenticationResults: [
      'mx.titan.email; dmarc=pass (p=REJECT sp=REJECT pct=100) header.from=airbnb.com',
      "mx.titan.email; dkim=pass header.d=email.airbnb.com",
    ],
    receivedSpf: ["pass (mx.titan.email: domain of airbnb.com designates 1.2.3.4 as permitted sender)"],
    dkimSignatureDomains: ["email.airbnb.com"],
    allowedForwarders: [],
    ...overrides,
  };
}

describe("evaluateAirbnbEmailAuthenticity — direct mode", () => {
  it("trusts the real observed split-header shape (dmarc/dkim on separate Authentication-Results headers, spf absent from both but Received-SPF present)", () => {
    const verdict = evaluateAirbnbEmailAuthenticity(baseDirect());
    expect(verdict).toEqual({ trusted: true });
  });

  it("trusts a single combined Authentication-Results header with all three results", () => {
    const verdict = evaluateAirbnbEmailAuthenticity(
      baseDirect({
        authenticationResults: [
          "mx.flockmail.com; dmarc=pass (p=REJECT) header.from=airbnb.com; dkim=pass header.d=automated.airbnb.com; spf=pass smtp.mailfrom=airbnb.com",
        ],
        receivedSpf: [],
        dkimSignatureDomains: ["automated.airbnb.com"],
      })
    );
    expect(verdict).toEqual({ trusted: true });
  });

  it("rejects a sender domain that is not airbnb.com even with passing auth headers", () => {
    const verdict = evaluateAirbnbEmailAuthenticity(
      baseDirect({ fromAddress: "Attacker <automated@not-airbnb.test>" })
    );
    expect(verdict.trusted).toBe(false);
  });

  it("rejects an explicit DMARC fail", () => {
    const verdict = evaluateAirbnbEmailAuthenticity(
      baseDirect({ authenticationResults: ["mx.titan.email; dmarc=fail header.from=airbnb.com", "mx.titan.email; dkim=pass"] })
    );
    expect(verdict.trusted).toBe(false);
  });

  it("rejects an explicit DKIM fail even when DMARC passes", () => {
    const verdict = evaluateAirbnbEmailAuthenticity(
      baseDirect({ authenticationResults: ["mx.titan.email; dmarc=pass header.from=airbnb.com", "mx.titan.email; dkim=fail"] })
    );
    expect(verdict.trusted).toBe(false);
  });

  it("rejects a DMARC pass that is not aligned to airbnb.com", () => {
    const verdict = evaluateAirbnbEmailAuthenticity(
      baseDirect({
        authenticationResults: [
          "mx.titan.email; dmarc=pass header.from=not-airbnb.test",
          "mx.titan.email; dkim=pass",
        ],
      })
    );
    expect(verdict.trusted).toBe(false);
  });

  it("rejects when SPF neither appears as spf= nor as a passing Received-SPF line", () => {
    const verdict = evaluateAirbnbEmailAuthenticity(baseDirect({ receivedSpf: [] }));
    expect(verdict.trusted).toBe(false);
  });

  it("rejects an explicit SPF fail", () => {
    const verdict = evaluateAirbnbEmailAuthenticity(
      baseDirect({
        authenticationResults: [
          "mx.titan.email; dmarc=pass header.from=airbnb.com; dkim=pass; spf=fail",
        ],
      })
    );
    expect(verdict.trusted).toBe(false);
  });

  it("rejects when a captured DKIM-Signature d= domain is not airbnb-related", () => {
    const verdict = evaluateAirbnbEmailAuthenticity(baseDirect({ dkimSignatureDomains: ["not-airbnb.test"] }));
    expect(verdict.trusted).toBe(false);
  });

  it("tolerates no DKIM-Signature domain captured at all (dkim=pass alone is sufficient)", () => {
    const verdict = evaluateAirbnbEmailAuthenticity(baseDirect({ dkimSignatureDomains: [] }));
    expect(verdict).toEqual({ trusted: true });
  });
});

describe("evaluateAirbnbEmailAuthenticity — forwarded mode", () => {
  function baseForwarded(overrides: Partial<AirbnbEmailAuthInput> = {}): AirbnbEmailAuthInput {
    return {
      mode: "forwarded",
      fromAddress: "Reservations Mailbox <reservations@hil-internal.test>",
      returnPath: "<reservations@hil-internal.test>",
      authenticationResults: [
        "mx.titan.email; dmarc=pass header.from=hil-internal.test; dkim=pass; spf=pass",
      ],
      receivedSpf: [],
      dkimSignatureDomains: [],
      allowedForwarders: ["reservations@hil-internal.test"],
      originalFromAddress: "Airbnb <automated@airbnb.com>",
      ...overrides,
    };
  }

  it("trusts an authorized forwarder with passing auth and a preserved airbnb.com original sender", () => {
    expect(evaluateAirbnbEmailAuthenticity(baseForwarded())).toEqual({ trusted: true });
  });

  it("trusts an authorized forwarder even when the original sender was not preserved", () => {
    expect(evaluateAirbnbEmailAuthenticity(baseForwarded({ originalFromAddress: null }))).toEqual({ trusted: true });
  });

  it("rejects an empty allowlist outright — nothing is trusted", () => {
    const verdict = evaluateAirbnbEmailAuthenticity(baseForwarded({ allowedForwarders: [] }));
    expect(verdict.trusted).toBe(false);
  });

  it("rejects a forwarder outside the allowlist", () => {
    const verdict = evaluateAirbnbEmailAuthenticity(
      baseForwarded({ fromAddress: "Someone Else <attacker@evil.test>", allowedForwarders: ["reservations@hil-internal.test"] })
    );
    expect(verdict.trusted).toBe(false);
  });

  it("falls back to Return-Path when From does not carry a usable address", () => {
    const verdict = evaluateAirbnbEmailAuthenticity(
      baseForwarded({ fromAddress: null, returnPath: "<reservations@hil-internal.test>" })
    );
    expect(verdict).toEqual({ trusted: true });
  });

  it("rejects a failed SPF/DKIM/DMARC on the forwarding hop even from an allowed forwarder", () => {
    const verdict = evaluateAirbnbEmailAuthenticity(
      baseForwarded({ authenticationResults: ["mx.titan.email; dmarc=fail; dkim=pass; spf=pass"] })
    );
    expect(verdict.trusted).toBe(false);
  });

  it("rejects when the preserved original sender is not airbnb.com", () => {
    const verdict = evaluateAirbnbEmailAuthenticity(baseForwarded({ originalFromAddress: "Attacker <fake@not-airbnb.test>" }));
    expect(verdict.trusted).toBe(false);
  });

  it("does not require DMARC alignment to airbnb.com for the forwarding hop itself", () => {
    // The forwarder's own domain (hil-internal.test) is what DMARC aligns to here, by
    // design — only the direct-mode branch enforces airbnb.com alignment.
    expect(evaluateAirbnbEmailAuthenticity(baseForwarded())).toEqual({ trusted: true });
  });
});
