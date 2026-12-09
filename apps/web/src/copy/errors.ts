import type { ErrorCode } from "@twocan/protocol";

export type ErrorCopy = { title: string; body: string };

/** One entry per protocol error code. The `Record` type makes a missing code a compile error. */
export const errorCopy: Record<ErrorCode, ErrorCopy> = {
  E_UNSUPPORTED_BROWSER: {
    title: "This browser can't run Twocan",
    body: "Update your browser, or use a recent Chrome, Edge, Firefox or Safari. Private windows can block the storage Twocan needs, so try a normal window too.",
  },
  E_SIGNAL_UNREACHABLE: {
    title: "Can't reach Twocan",
    body: "Check your internet connection and try again.",
  },
  E_SIGNAL_LOST: {
    title: "Lost contact with Twocan",
    body: "The connection to our servers dropped and couldn't recover. Start a new transfer.",
  },
  E_ROOM_NOT_FOUND: {
    title: "This link isn't active",
    body: "The sender may have closed their tab. Ask them to share a new link.",
  },
  E_ROOM_FULL: {
    title: "This link is already in use",
    body: "Someone else has opened it. Ask the sender for a new link.",
  },
  E_ROOM_EXPIRED: {
    title: "This link expired",
    body: "Nobody opened it in time. Ask the sender for a new link.",
  },
  E_BAD_CODE: {
    title: "That code didn't work",
    body: "Check the code with the sender and try again.",
  },
  E_TOO_MANY_ATTEMPTS: {
    title: "Too many wrong codes",
    body: "This transfer was closed to keep it safe. Ask the sender to share a new link.",
  },
  E_RATE_LIMITED: {
    title: "Too many attempts from your network",
    body: "Wait a few minutes and try again.",
  },
  E_PROTOCOL_VERSION: {
    title: "Twocan was updated",
    body: "Ask the other person to refresh their page, then try again.",
  },
  E_ICE_FAILED: {
    title: "Couldn't connect to the other device",
    body: "Your networks block direct connections and the relay couldn't help. Try another network.",
  },
  E_RELAY_DISABLED: {
    title: "A relay is needed for this connection",
    body: "Your networks block direct connections, and you've turned the relay off in settings.",
  },
  E_RELAY_QUOTA: {
    title: "The relay is full for now",
    body: "This month's free relay quota is used up. Direct transfers still work: try another network or turn off your VPN.",
  },
  E_RELAY_TOO_LARGE: {
    title: "Too large for a relayed transfer",
    body: "Relayed transfers can carry up to 5 GB. Try another network, turn off your VPN, or send fewer files.",
  },
  E_PEER_LEFT: {
    title: "The other person left",
    body: "Their tab was closed. Files that finished are saved.",
  },
  E_DECLINED: {
    title: "The receiver declined",
    body: "No files were sent.",
  },
  E_CANCELLED: {
    title: "Transfer cancelled",
    body: "Files that finished are saved. The rest were discarded.",
  },
  E_RESUME_TIMEOUT: {
    title: "Couldn't reconnect",
    body: "The connection stayed down for over 2 minutes. Files that finished are saved.",
  },
  E_PERMISSION_DENIED: {
    title: "Twocan needs a place to save the files",
    body: "Choose a location when your browser asks, or decline the transfer.",
  },
  E_DISK_FULL: {
    title: "Your disk is full",
    body: "Free up space or choose another location to continue.",
  },
  E_WRITE_FAILED: {
    title: "Couldn't save the file",
    body: "Your browser couldn't write to that location. Choose another one to continue.",
  },
  E_SOURCE_CHANGED: {
    title: "A file changed while sending",
    body: "The sender's file was modified or deleted, so it was skipped.",
  },
  E_INTEGRITY: {
    title: "A file didn't arrive intact",
    body: "It was discarded rather than saved damaged. Try sending it again.",
  },
  E_QUOTA_TOO_SMALL: {
    title: "Not enough space in this browser",
    body: "This browser can't store files this large. Free up disk space, or open the link in Chrome or Edge on a computer, which save straight to disk.",
  },
  E_INTERNAL: {
    title: "Something went wrong",
    body: "This is a bug in Twocan. Please report it on GitHub.",
  },
};
