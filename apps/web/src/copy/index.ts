export { type ErrorCopy, errorCopy } from "./errors.ts";

/** All user-facing text. Kept in one place so translations can be added later. */
export const copy = {
  brand: "Twocan",
  nav: { source: "View source on GitHub" },
  theme: {
    system: "Theme: system. Switch to light",
    light: "Theme: light. Switch to dark",
    dark: "Theme: dark. Switch to system",
  },
  home: {
    eyebrow: "Peer-to-peer · End-to-end encrypted",
    title: "Drop files. Share a link.",
    titleAccent: "They download straight from you.",
    lede: "Files go from your browser to theirs. Nothing is uploaded, nothing is stored, and there's no size limit or account.",
    dropTitle: "Drop files anywhere",
    dropHint: "Any size, any type. Folders work too.",
    choose: "Choose files",
    receive: "Have a code? Receive files",
    keepOpen: "Both of you keep the tab open while files move.",
    dropOverlay: "Drop to add files",
  },
  files: {
    total: (count: string, size: string) => `${count} · ${size}`,
    remove: (name: string) => `Remove ${name}`,
    addMore: "Add more",
    clear: "Clear all",
  },
  share: {
    title: "Share this link",
    preparing: "Preparing a secure link…",
    waitingAccept: "Connected. Waiting for the receiver to accept…",
    receiverStaged:
      "The receiver's browser keeps the files while they arrive, then saves them as downloads.",
    shareSheet: "Share",
    shareText: "Here are the files. Open the link to download them straight from me.",
    waiting: "Waiting for the receiver to open the link",
    verifying: "Receiver found. Checking the secure connection…",
    connecting: "Connecting directly to the receiver…",
    copy: "Copy link",
    copied: "Copied",
    or: "or tell them the code",
    codeHint: "They type it at",
    scan: "Scan on a phone",
    expires: (time: string) => `Link works until ${time} if nobody opens it.`,
    wrongCode: (n: number) =>
      n === 1
        ? "Someone tried a wrong code. 2 tries left."
        : `Someone tried a wrong code. ${3 - n} ${3 - n === 1 ? "try" : "tries"} left.`,
    intruder: "Someone else tried to open your link. They were turned away.",
    cancel: "Cancel",
    canStillEdit: "You can still add or remove files until they connect.",
  },
  verify: {
    title: "Verification code",
    hint: "Both screens show the same emoji. If they don't match, cancel.",
  },
  connection: {
    direct: "Direct",
    relay: "Relayed",
    directHint: "Files go straight between your devices.",
    relayHint:
      "Your networks block a direct connection, so an encrypted relay passes the data along.",
  },
  relay: {
    title: "This transfer goes through a relay",
    body: "Your network (or theirs) blocks direct connections, often because of a VPN, a corporate firewall or a mobile carrier. A relay server passes the encrypted data between you. It cannot read your files.",
    limits: (limit: string) => `Relayed transfers can carry up to ${limit}.`,
    meter: (pct: string) => `Relay: ${pct} of this month's shared quota used`,
    tips: "To send more: try another Wi-Fi network, turn off your VPN, or send fewer files.",
  },
  receive: {
    title: "Receive files",
    lede: "Type the code the sender gave you.",
    placeholder: "7-otter-crisp-lamp",
    submit: "Connect",
    invalid: "That doesn't look like a Twocan code. It's a number and three words.",
    joining: "Connecting to the sender…",
    verifying: "Checking the secure connection…",
    connecting: "Connecting directly to the sender…",
    noLink: "This link is incomplete. Ask the sender to copy it again.",
  },
  offer: {
    title: "Files for you",
    from: "Sent straight from the sender's device. Nothing is downloaded until you accept.",
    accept: "Accept and choose where to save",
    choosing: "Choose where to save in your browser's dialog…",
    decline: "Decline",
    savePrompt: "Your browser will ask where to save.",
    more: (n: string) => `and ${n} more`,
    acceptStaged: "Accept and receive",
    staged:
      "Your browser keeps the files while they arrive. You save them when the transfer finishes.",
    room: (size: string) => `This browser can store about ${size} for Twocan.`,
    tooBig:
      "These files may not fit in this browser's storage. Accepting asks for more space; if that is not enough, free up disk space or use Chrome or Edge on a computer.",
    braveTip:
      'Using Brave? Turn on "File System Access API" at brave://flags and restart, to save straight to disk with no size limit.',
    preparing: "Preparing your browser's storage…",
  },
  progress: {
    sending: "Sending",
    receiving: "Receiving",
    of: (done: string, total: string) => `${done} of ${total}`,
    speed: "Speed",
    eta: "Time left",
    keepOpen: "Keep this tab open until the transfer finishes.",
    cancel: "Cancel transfer",
  },
  done: {
    sent: "Files sent",
    received: "Files received",
    summary: (files: string, size: string) => `${files} · ${size}`,
    verified: "Every file was checked end to end (BLAKE3).",
    someFailed: (n: string) => `${n} could not be transferred.`,
    hashes: "Show file hashes",
    again: "Send more files",
    receiveAgain: "Receive more",
    declined: "The receiver declined. No files were sent.",
    ready: "Files are ready",
    saveHint: "Saving copies the files from your browser's storage to your Downloads folder.",
    save: "Save",
    saveOne: (name: string) => `Save ${name}`,
    saveAll: "Save all",
    saved: "Saved",
  },
  actions: {
    home: "Back to start",
    retry: "Try again",
  },
  features: [
    {
      title: "Direct",
      body: "Files travel from device to device. No upload first, no waiting twice.",
    },
    {
      title: "Private",
      body: "Encrypted in your browser with keys our servers never see.",
    },
    {
      title: "Unlimited",
      body: "Streams straight to disk, so 5 MB and 500 GB work the same way.",
    },
  ],
  unsupported: {
    title: "This browser is too old for Twocan",
    body: "Twocan needs a browser that can connect directly to another browser and keep files while they arrive. Update your browser, or use a recent Chrome, Edge, Firefox or Safari.",
    browsers: "Get a current browser",
    details: "Missing features",
  },

  footer: {
    tagline: "Open source, MIT licensed.",
  },
} as const;
