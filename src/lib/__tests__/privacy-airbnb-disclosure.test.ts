import { describe, it, expect } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { vi } from "vitest";

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) =>
    createElement("a", { href, ...rest }, children),
}));
vi.mock("@/components/layout/Navbar", () => ({
  default: () => createElement("nav"),
}));
vi.mock("@/components/layout/Footer", () => ({
  default: () => createElement("footer"),
}));

import PrivacyPage from "@/app/privacy/page";

function renderPrivacyPage(): string {
  return renderToStaticMarkup(createElement(PrivacyPage));
}

describe("Privacy page: Airbnb-sync disclosure (UGSR §12 item 4, DEC-047)", () => {
  it("discloses that reservation details are synchronized from third-party booking platforms such as Airbnb", () => {
    const html = renderPrivacyPage();
    expect(html).toMatch(/third-party booking platform such as Airbnb/i);
    expect(html).toMatch(/synchronize reservation details/i);
    expect(html).toMatch(/Philippine Data Privacy Act of 2012 \(RA 10173\)/);
  });

  it("covers Airbnb-sourced reservation data in the Data Retention section", () => {
    const html = renderPrivacyPage();
    expect(html).toMatch(/Reservation details we receive from third-party booking platforms such as Airbnb/);
  });

  it("shows the updated Last updated date", () => {
    const html = renderPrivacyPage();
    expect(html).toContain("Last updated: December 26, 2026");
    expect(html).not.toContain("November 18, 2026");
  });

  it("never mentions SmartLock codes, PINs, or internal architecture", () => {
    const html = renderPrivacyPage();
    expect(html).not.toMatch(/smartlock|pin\b|GuestStay|ExternalCalendarEvent/i);
  });
});
