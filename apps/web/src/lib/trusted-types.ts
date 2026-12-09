/**
 * The one Trusted Types policy, `twocan`, allowed by the CSP (`trusted-types twocan`). It only
 * turns same-origin URLs into script URLs, which is all that worker creation needs. Browsers
 * without Trusted Types get the plain string.
 */
type Policy = { createScriptURL(url: string): unknown };
type TrustedTypesApi = {
  createPolicy(name: string, rules: { createScriptURL(url: string): string }): Policy;
};

let policy: Policy | undefined;

export function trustedScriptUrl(url: string): string {
  const tt = (globalThis as { trustedTypes?: TrustedTypesApi }).trustedTypes;
  if (!tt) return url;
  policy ??= tt.createPolicy("twocan", {
    createScriptURL(raw) {
      const parsed = new URL(raw, location.href);
      if (parsed.origin !== location.origin) throw new TypeError("blocked cross-origin script URL");
      return parsed.href;
    },
  });
  // A TrustedScriptURL; `Worker` accepts it wherever a string is accepted.
  return policy.createScriptURL(url) as string;
}
