import { describe, expect, it } from "vitest";
import { PUBLIC_ORIGIN_HEADER } from "@storesy/shared";
import {
  assertOriginAllowed,
  isAllowedOrigin,
  preflight,
  primaryOrigin,
} from "../src/core/security";

function envWith(webOrigin: string): Env {
  return { WEB_ORIGIN: webOrigin } as unknown as Env;
}

describe("origin allowlist", () => {
  it("matches exact origins and scheme/port subdomain wildcards", () => {
    const env = envWith(
      "https://smbiz.pages.dev, https://*.drhasseenah.com/, http://*.localhost:5173",
    );

    expect(isAllowedOrigin("https://smbiz.pages.dev", env)).toBe(true);
    expect(isAllowedOrigin("https://store.drhasseenah.com", env)).toBe(true);
    expect(isAllowedOrigin("https://a.b.drhasseenah.com", env)).toBe(true);
    expect(isAllowedOrigin("http://app.localhost:5173", env)).toBe(true);
    expect(isAllowedOrigin("http://shop.localhost:5173", env)).toBe(true);
    expect(isAllowedOrigin("http://localhost:5173", env)).toBe(false); // apex
  });

  it("never matches the apex, another scheme/port, or a lookalike host", () => {
    const env = envWith("https://*.drhasseenah.com");

    expect(isAllowedOrigin("https://drhasseenah.com", env)).toBe(false);
    expect(isAllowedOrigin("http://store.drhasseenah.com", env)).toBe(false);
    expect(isAllowedOrigin("https://store.drhasseenah.com:8443", env)).toBe(false);
    expect(isAllowedOrigin("https://evil-drhasseenah.com", env)).toBe(false);
    expect(isAllowedOrigin("https://drhasseenah.com.evil.test", env)).toBe(false);
  });

  it("rejects lookalikes on state-changing requests", () => {
    const env = envWith("https://*.drhasseenah.com");
    const request = (origin: string) =>
      new Request("https://api.example.com/api/auth/login", {
        method: "POST",
        headers: { Origin: origin },
      });

    expect(() => assertOriginAllowed(request("https://shop.drhasseenah.com"), env)).not.toThrow();
    expect(() =>
      assertOriginAllowed(request("https://drhasseenah.com.evil.test"), env),
    ).toThrowError("Request origin is not allowed");
  });

  it("picks the first concrete origin for links", () => {
    const env = envWith("https://*.drhasseenah.com, https://store.drhasseenah.com");
    expect(primaryOrigin(env)).toBe("https://store.drhasseenah.com");
  });

  it("trusts a proxied same-origin write on an unlisted custom domain", () => {
    const env = envWith("https://drhasseenah.pages.dev");
    const request = (origin: string, publicOrigin: string) =>
      new Request("https://storesy-api.acct.workers.dev/api/auth/login", {
        method: "POST",
        headers: { Origin: origin, [PUBLIC_ORIGIN_HEADER]: publicOrigin },
      });

    expect(() =>
      assertOriginAllowed(
        request("https://new-custom.example", "https://new-custom.example"),
        env,
      ),
    ).not.toThrow();
    expect(() =>
      assertOriginAllowed(request("https://evil.example", "https://new-custom.example"), env),
    ).toThrowError("Request origin is not allowed");
    expect(() => assertOriginAllowed(request("https://evil.example", ""), env)).toThrowError(
      "Request origin is not allowed",
    );
  });

  it("only reflects CORS for the proxied origin that actually matches", () => {
    const env = envWith("https://drhasseenah.pages.dev");
    const options = (origin: string) =>
      preflight(
        new Request("https://storesy-api.acct.workers.dev/api/auth/login", {
          method: "OPTIONS",
          headers: { Origin: origin, [PUBLIC_ORIGIN_HEADER]: "https://new-custom.example" },
        }),
        env,
      );

    expect(options("https://new-custom.example").headers.get("Access-Control-Allow-Origin")).toBe(
      "https://new-custom.example",
    );
    expect(options("https://evil.example").headers.get("Access-Control-Allow-Origin")).toBeNull();
  });
});
