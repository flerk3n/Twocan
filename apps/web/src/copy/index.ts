export { type ErrorCopy, errorCopy } from "./errors.ts";

/** All user-facing text. Kept in one place so translations can be added later (D-033). */
export const copy = {
  brand: "Twocan",
  nav: { github: "GitHub", source: "View source on GitHub" },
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
    preview: "Developer preview: transfers arrive in milestone M3",
    keepOpen: "Both of you keep the tab open while files move.",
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
    title: "Twocan needs a Chromium browser",
    body: "Twocan saves files straight to your disk using features only Chromium browsers have. On iPhone and iPad every browser uses Safari's engine, so please use a computer.",
    browsers: "Get a supported browser",
    details: "Missing features",
  },
  footer: {
    tagline: "Open source, MIT licensed.",
  },
} as const;
