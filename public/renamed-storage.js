/* global localStorage, sessionStorage */
// What the app kept in the webview's storage under its working name,
// md-editor, before it was called AnotherMD: each key starting `md-editor.`
// moves to the same key starting `anothermd.`, so a copy of the app
// installed over one from before keeps its settings (src/settings.ts) and
// what a page noted for the page loaded after it (src/document.ts).
//
// index.html runs this first, in <head>, before public/theme.js reads the
// theme and before the app's modules read anything, so nothing ever reads
// a key under the old name. Each old key is read once, written under its
// new name, then removed. If the new key has a value already, that value
// wins, and the old one is only removed. A key whose new value can't be
// written stays as it is, for the next start to move. Every step is
// synchronous, so a page loaded again part-way finds each key moved or
// not, never lost: a key is only removed once its value is under the new
// name.
//
// A plain script, not a module, for the same reasons as public/theme.js:
// it runs as soon as it is parsed, and `default-src 'self'` allows it.
(function () {
  var OLD = "md-editor.";
  var NEW = "anothermd.";
  [
    function () {
      return localStorage;
    },
    function () {
      return sessionStorage;
    },
  ].forEach(function (storage) {
    try {
      var store = storage();
      var keys = [];
      for (var i = 0; i < store.length; i++) {
        var key = store.key(i);
        if (key !== null && key.indexOf(OLD) === 0) keys.push(key);
      }
      keys.forEach(function (old) {
        try {
          var value = store.getItem(old);
          var renamed = NEW + old.slice(OLD.length);
          if (value !== null && store.getItem(renamed) === null) store.setItem(renamed, value);
          store.removeItem(old);
        } catch {
          // Not moved: still under the old name, for the next start.
        }
      });
    } catch {
      // Storage turned off: nothing kept, so nothing to move.
    }
  });
})();
