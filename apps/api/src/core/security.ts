import { PUBLIC_ORIGIN_HEADER } from "@storesy/shared";
import { forbidden } from "./errors";

/**
 * Comma-separated allowlist from `WEB_ORIGIN`. Exact origins are listed as-is
 * (e.g. `https://smbiz.pages.dev`); subdomain wildcards are written with a
 * leading `*.` (e.g. `https://*.drhasseenah.com`) and match any depth of
 * subdomain for the same scheme and port, but never the apex domain itself.
 */
export function allowedOrigins(env: Env): string[] {
  return env.WEB_ORIGIN.split(",")
    .map((origin) => origin.trim().replace(/\/+$/, ""))
    .filter(Boolean);
}

/** The first concrete origin (wildcards can't build links). */
export function primaryOrigin(env: Env): string {
  return allowedOrigins(env).find((origin) => !origin.includes("*")) ?? "";
}

function matchesPattern(origin: string, pattern: string): boolean {
  if (pattern === origin) return true;
  if (!pattern.includes("*")) return false;
  try {
    const parsedPattern = new URL(pattern);
    const parsedOrigin = new URL(origin);
    if (
      !parsedPattern.hostname.startsWith("*.") ||
      parsedPattern.hostname.indexOf("*", 1) !== -1 ||
      parsedPattern.pathname !== "/" ||
      parsedPattern.search !== "" ||
      parsedPattern.hash !== "" ||
      parsedPattern.username !== "" ||
      parsedPattern.password !== ""
    ) {
      return false;
    }
    if (
      parsedOrigin.protocol !== parsedPattern.protocol ||
      parsedOrigin.port !== parsedPattern.port ||
      parsedOrigin.pathname !== "/" ||
      parsedOrigin.search !== "" ||
      parsedOrigin.hash !== ""
    ) {
      return false;
    }
    const suffix = parsedPattern.hostname.slice(1); // ".drhasseenah.com"
    const hostname = parsedOrigin.hostname.toLowerCase();
    return hostname.endsWith(suffix) && hostname.length > suffix.length;
  } catch {
    return false;
  }
}

/** Exact match or configured `scheme://*.suffix` wildcard (same scheme/port). */
export function isAllowedOrigin(origin: string, env: Env): boolean {
  return allowedOrigins(env).some((pattern) => matchesPattern(origin, pattern));
}

/** The public origin the Pages Function stamped, only if it is a valid origin. */
function proxiedPublicOrigin(request: Request): string | null {
  const value = request.headers.get(PUBLIC_ORIGIN_HEADER);
  if (!value) return null;
  try {
    return new URL(value).origin === value ? value : null;
  } catch {
    return null;
  }
}

/**
 * Is this browser Origin safe for this request? Either it is the Worker's own
 * origin, explicitly allowlisted by WEB_ORIGIN, or it matches the public origin
 * the Pages Function recorded for the host the browser visited. The last one
 * makes every custom domain attached to the Pages project same-origin without
 * listing it here.
 */
export function isTrustedRequestOrigin(request: Request, origin: string, env: Env): boolean {
  if (proxiedPublicOrigin(request) === origin) return true;
  return isSameOrigin(request, origin) || isAllowedOrigin(origin, env);
}

/** CORS preflight for the SPA; credentials (cookies) are allowed for allowlisted origins only. */
export function preflight(request: Request, env: Env): Response {
  const origin = request.headers.get("Origin");
  const headers: Record<string, string> = {
    "Access-Control-Allow-Methods":
      request.headers.get("Access-Control-Request-Method") ??
      "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers":
      request.headers.get("Access-Control-Request-Headers") ?? "Content-Type",
    "Access-Control-Max-Age": "86400",
    "Access-Control-Allow-Credentials": "true",
    Vary: "Origin",
  };
  if (origin && isTrustedRequestOrigin(request, origin, env)) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  return new Response(null, { status: 204, headers });
}

/**
 * CSRF guard for state-changing requests: browsers always attach Origin on
 * POST/PUT/PATCH/DELETE, so a mismatching Origin is rejected outright.
 * Requests without an Origin (curl, server-to-server) are allowed.
 *
 * Same-origin is always allowed: the public sales page (`/<slug>`) posts the
 * checkout back to the very host that served it, and that host isn't
 * necessarily the SPA's `WEB_ORIGIN` (a custom storefront domain, for one).
 * A same-origin request carries no cross-site risk — the browser derived it
 * from the response that already ran on that origin. Behind the Pages proxy
 * the public origin is carried in PUBLIC_ORIGIN_HEADER, stamped by the Pages
 * Function; browsers cannot add that header to a cross-origin request without
 * passing preflight first.
 */
export function assertOriginAllowed(request: Request, env: Env): void {
  const method = request.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return;
  const origin = request.headers.get("Origin");
  if (!origin) return;
  if (isTrustedRequestOrigin(request, origin, env)) return;
  throw forbidden("csrf_rejected", "Request origin is not allowed");
}

function isSameOrigin(request: Request, origin: string): boolean {
  try {
    return origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}

const BASE_SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
  "X-Frame-Options": "DENY",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Cross-Origin-Opener-Policy": "same-origin",
};

/**
 * Applied to every response: CORS for the allowlisted SPA origin, request id,
 * hardening headers, and any Set-Cookie the handler staged on the context.
 */
export function finalize(
  response: Response,
  request: Request,
  env: Env,
  requestId: string,
  pendingCookies: string[] = [],
): Response {
  const headers = new Headers(response.headers);
  headers.set("X-Request-Id", requestId);
  for (const [key, value] of Object.entries(BASE_SECURITY_HEADERS)) {
    if (!headers.has(key)) headers.set(key, value);
  }

  const origin = request.headers.get("Origin");
  if (origin && isTrustedRequestOrigin(request, origin, env)) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Access-Control-Allow-Credentials", "true");
    headers.append("Vary", "Origin");
  }

  for (const cookie of pendingCookies) headers.append("Set-Cookie", cookie);

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
