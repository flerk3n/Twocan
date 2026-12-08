(() => {
  try {
    const stored = localStorage.getItem("twocan-theme");
    const dark =
      stored === "dark" ||
      (stored !== "light" && window.matchMedia("(prefers-color-scheme: dark)").matches);
    document.documentElement.classList.toggle("dark", dark);
  } catch {
    // Storage blocked: fall back to the light theme.
  }
})();
