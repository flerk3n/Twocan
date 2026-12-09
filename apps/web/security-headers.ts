/**
 * Production response headers.
 * Used for the Cloudflare Pages `_headers` file and for `vite preview`, so E2E tests run under the real CSP.
 * Not applied to `vite dev`, whose HMR needs inline scripts.
 */
export function securityHeaders(signalUrl: string | undefined): Record<string, string> {
  const connect = ["'self'"];
  if (signalUrl) {
    const url = new URL(signalUrl);
    const ws = `${url.protocol === "https:" ? "wss:" : "ws:"}//${url.host}`;
    connect.push(url.origin, ws);
  }

  const csp = [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src ${connect.join(" ")}`,
    "worker-src 'self'",
    "manifest-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "require-trusted-types-for 'script'",
    // One named policy, used only to turn same-origin URLs into worker script URLs.
    "trusted-types twocan",
  ].join("; ");

  return {
    "Content-Security-Policy": csp,
    "Strict-Transport-Security": "max-age=63072000; includeSubDomains; preload",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  };
}

/** Renders headers in Cloudflare Pages `_headers` format. */
export function pagesHeadersFile(headers: Record<string, string>): string {
  const lines = ["/*", ...Object.entries(headers).map(([k, v]) => `  ${k}: ${v}`)];
  lines.push("", "/assets/*", "  Cache-Control: public, max-age=31536000, immutable", "");
  return lines.join("\n");
}
