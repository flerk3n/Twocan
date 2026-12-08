/** Wire protocol version. Bump only for breaking changes; clients support this and the previous one (D-032). */
export const PROTOCOL_VERSION = 1;

/** Oldest protocol version this build can still talk to. */
export const MIN_PROTOCOL_VERSION = 1;

/** Version prefix of share links: `https://<host>/r#<LINK_VERSION>.<roomId>.<secret>`. */
export const LINK_VERSION = 1;
