import { hmac } from "@noble/hashes/hmac.js";
import { sha1 } from "@noble/hashes/legacy.js";
import { utf8ToBytes } from "@noble/hashes/utils.js";
import { type IceServer, iceServersSchema } from "@twocan/protocol";
import type { IceRequest } from "./room.ts";

/**
 * Where ICE servers and TURN credentials come from (D-009, D-062). Credentials last one hour
 * and are refreshed through `refresh-ice` while a relayed transfer runs.
 */
export interface IceProvider {
  issue(request: IceRequest): Promise<IceServer[]>;
}

export const ICE_TTL_SECONDS = 3600;

/** STUN only. For local development without TURN. */
export function stunOnlyProvider(urls: string[] = ["stun:stun.cloudflare.com:3478"]): IceProvider {
  return { issue: async () => [{ urls }] };
}

/**
 * Cloudflare Realtime TURN (D-042). Each credential is tagged with a quota key so per-room
 * usage can be read from analytics and enforced (D-061).
 */
export function cloudflareIceProvider(options: {
  keyId: string;
  apiToken: string;
  fetch?: typeof fetch;
  ttlSeconds?: number;
  /** Maps a request to the `customIdentifier` stored with the credential. */
  quotaKey: (request: IceRequest) => string;
}): IceProvider {
  const doFetch = options.fetch ?? fetch;
  const url = `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(options.keyId)}/credentials/generate-ice-servers`;
  return {
    async issue(request) {
      const res = await doFetch(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${options.apiToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          ttl: options.ttlSeconds ?? ICE_TTL_SECONDS,
          customIdentifier: options.quotaKey(request),
        }),
      });
      if (!res.ok) throw new Error(`TURN credentials failed: HTTP ${res.status}`);
      const body = (await res.json()) as { iceServers?: unknown };
      return iceServersSchema.parse(body.iceServers);
    },
  };
}

/**
 * coturn with `use-auth-secret` (the TURN REST convention), for self-hosting:
 * username `<expiry>:<label>`, credential `base64(HMAC-SHA1(secret, username))`.
 */
export function coturnIceProvider(options: {
  secret: string;
  stunUrls: string[];
  turnUrls: string[];
  now: () => number;
  ttlSeconds?: number;
  label: (request: IceRequest) => string;
}): IceProvider {
  return {
    async issue(request) {
      const expiry = Math.floor(options.now() / 1000) + (options.ttlSeconds ?? ICE_TTL_SECONDS);
      const username = `${expiry}:${options.label(request)}`;
      const credential = toBase64(hmac(sha1, utf8ToBytes(options.secret), utf8ToBytes(username)));
      return [{ urls: options.stunUrls }, { urls: options.turnUrls, username, credential }];
    },
  };
}

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}
