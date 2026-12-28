export { type ErrorCopy, errorCopy } from "./errors.ts";

/** All user-facing text. Kept in one place so translations can be added later. */
export const copy = {
  brand: "Twocan",
  nav: { source: "View source on GitHub", receive: "Receive files" },
  theme: {
    system: "Theme: system. Switch to light",
    light: "Theme: light. Switch to dark",
    dark: "Theme: dark. Switch to system",
  },
  home: {
    title: "Drop files. Share a link.",
    lede: "They download straight from your browser to theirs. No upload, no account, no size limit.",
    dropTitle: "Drop files anywhere",
    dropHint: "Any type, any size. Or paste them.",
    choose: "Choose files",
    haveCode: "Did someone give you a code?",
    receive: "Receive files",
    dropOverlay: "Let go to add them",
    sceneAlt:
      "A toucan holds a page in its bill. As you scroll, it carries the page across the hills to a second toucan.",
  },
  trip: [
    {
      title: "It leaves from your browser",
      body: "There's no upload to sit through first. The moment they accept, your files are on their way.",
    },
    {
      title: "Sealed before takeoff",
      body: "Your browser encrypts every piece before it leaves. The keys are made on your two devices, and our servers never see them.",
    },
    {
      title: "It doesn't stop at a server",
      body: "Nothing is stored along the way, so there's no copy to leak, expire or clean up. If your networks block a direct path, a relay passes the sealed data along without being able to read it.",
    },
    {
      title: "It takes two",
      body: "You at one end, them at the other. Keep both tabs open until it lands, and that's the whole trick.",
    },
  ],
  wait: {
    title: "Nobody waits twice",
    body: "With an upload service, they can't start until you've finished. Here both happen at once.",
    size: "How much are you sending?",
    speed: "How fast is your upload?",
    speedValue: (mbps: number) => `${mbps} Mbps`,
    service: "Upload, then download",
    direct: "Twocan",
    uploading: "You upload",
    downloading: "They download",
    both: "Both at once",
    note: (mbps: number) =>
      `This is arithmetic, not a benchmark. It assumes a direct connection, a ${mbps} Mbps download at their end, and that they start the second your upload finishes.`,
  },
  privacy: {
    title: "What our servers see",
    body: "A small server introduces your two browsers, then steps aside.",
    seesTitle: "It can see",
    sees: [
      "That a link was opened, and when",
      "The IP addresses connecting, which are never logged in full",
      "Roughly how big a transfer was and whether it finished",
    ],
    neverTitle: "It never sees",
    never: [
      "Your files",
      "Their names",
      "Your link's secret or the words in your code",
      "The encryption keys",
    ],
    source: "Read the source",
  },
  limits: {
    title: "Good to know",
    rows: [
      {
        term: "Both tabs stay open",
        detail: "Files come from your device, so closing either tab ends the transfer.",
      },
      {
        term: "One link, one person",
        detail:
          "Each link works for a single receiver, and expires after 30 minutes if nobody opens it.",
      },
      {
        term: "Any size in Chrome and Edge",
        detail:
          "On a computer they save straight to disk. Firefox, Safari and phones hold files in the browser first, so free space there is the limit.",
      },
      {
        term: "5 GB through a relay",
        detail:
          "Some company networks, VPNs and mobile carriers block direct connections. You'll see it on screen when that happens.",
      },
    ],
  },
  closing: {
    title: "Got something to send?",
    send: "Send files",
    receive: "Enter a code",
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
    or: "Or read them this code",
    codeHint: "They type it at",
    scan: "Scan with a phone",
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
  details: {
    toggle: "Connection details",
    collecting: "Collecting numbers…",
    copy: "Copy details",
    copied: "Copied",
    copyHint: "Has no file names, codes or IP addresses.",
    sections: { route: "Route", network: "Network", sending: "Sending", receiving: "Receiving" },
    route: "Connection",
    routeNow: "Path in use now",
    connectionValue: {
      direct: "Direct",
      "relay-udp": "Relayed over UDP",
      "relay-tcp": "Relayed over TCP",
      "relay-tls": "Relayed over TLS",
      none: "Not connected",
    },
    thisDevice: "This device",
    otherDevice: "Other device",
    nat: "Your network's NAT",
    natValue: {
      "same-port": "Keeps one port (easy)",
      "changes-port": "Changes port per destination (hard)",
      unknown: "Unknown",
    },
    ipv6: "IPv6 on this device",
    ipv6Value: (seen: boolean) => (seen ? "Yes" : "Not seen"),
    lanes: "Connections side by side",
    connectTime: "Time to connect",
    rtt: "Round trip",
    rttRange: (min: string, max: string) => `${min} to ${max} so far`,
    checks: "Connectivity checks answered",
    checksValue: (answered: number, sent: number) => `${answered} of ${sent}`,
    overhead: "Extra bytes on the wire",
    overheadHint:
      "Headers plus resent packets. Around 5–8% is normal; much more means lost packets.",
    average: "Average speed",
    waitingOn: "Waiting on",
    waitingValue: {
      idle: "Nothing",
      network: "The network",
      receiver: "The receiver",
      reading: "Reading the file",
      encrypting: "Encrypting",
    },
    timeSplit: "Time spent waiting",
    inFlight: "Sent, not yet saved",
    inFlightValue: (sent: string, max: string) => `${sent} of ${max} allowed`,
    browserQueue: "Queued in this browser",
    queued: "Chunks waiting to be saved",
    writeTime: "Saving one 64 KB chunk",
    decryptTime: "Decrypting one 64 KB chunk",
    savingTo: "Saving to",
    savingValue: (sink: string | null) =>
      sink === "disk" || sink === "file" || sink === "directory"
        ? "Disk, through the save dialog"
        : sink === "browser-storage" || sink === "opfs"
          ? "Browser storage, then a download"
          : "Unknown",
    endKind: {
      host: "Local network address",
      srflx: "Public address found by STUN",
      prflx: "Address learned from the other side",
      relay: "Relay server",
      unknown: "Unknown",
    },
    speedChart: "Speed, each sample",
    rttChart: "Round trip, each sample",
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
    reconnecting: "Connection lost. Reconnecting…",
    reconnectingHint: "Once it's back, the transfer continues where it stopped.",
    cancel: "Cancel transfer",
    you: "You",
    them: "Them",
    relay: "Relay",
    tab: (pct: number, label: string) => `${pct}% ${label}`,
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
  unsupported: {
    title: "This browser is too old for Twocan",
    body: "Twocan needs a browser that can connect directly to another browser and keep files while they arrive. Update your browser, or use a recent Chrome, Edge, Firefox or Safari.",
    browsers: "Get a current browser",
    details: "Missing features",
  },

  footer: {
    tagline: "Free and open source, under the MIT license.",
  },
} as const;
