/* global document, localStorage, matchMedia */
// The page's theme before its first frame. index.html runs
// this in <head>, before the body is parsed and before the app's modules,
// so a dark page is never drawn light first. src/theme.ts sets the same
// attribute once the app starts, and keeps it up to date from then on.
// The key and the rule are src/theme.ts's (THEME_KEY, resolveTheme): Light
// or Dark if the user chose one, otherwise what the OS prefers.
//
// A plain script, not a module, so it runs as soon as it is parsed, and a
// file of the app's own, which the CSP's `default-src 'self'` allows where
// it would block an inline script. Vite copies it into the build as it is.
(function () {
  var choice = null;
  try {
    choice = localStorage.getItem("anothermd.theme");
  } catch {
    // Storage turned off: follow the OS.
  }
  var dark =
    choice === "dark" ||
    (choice !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
})();
