(function () {
  // why: owner decision 2026-11-30 — copies share an origin, so each asset-route id owns its choice.
  // Capture currentScript before DOM-ready; stock and static-export URLs keep the historical key.
  var scriptSrc = document.currentScript ? document.currentScript.src : "";
  var themeAsset = scriptSrc.match(/\/theme-assets\/([^/?#]+)\/scripts\/theme-toggle\.js(?:[?#]|$)/);
  var STORAGE_KEY = (themeAsset ? themeAsset[1] : "tovu-theme") + ":relay";
  var root = document.documentElement;

  function apply({ mode }, _optional = {}) {
    if (mode === "light") root.setAttribute("data-theme", "light");
    else root.removeAttribute("data-theme");
  }

  var saved = null;
  try { saved = localStorage.getItem(STORAGE_KEY); } catch (e) { /* Storage can be unavailable; the current theme still works. */ }
  if (saved === "light" || saved === "dark") apply({ mode: saved });

  // Every [data-theme-toggle] is wired, not only the first: the header has one and the mobile menu
  // drawer (nav.html's <dialog class="mnav">) has another, and both must stay in step.
  document.addEventListener("DOMContentLoaded", function () {
    var buttons = document.querySelectorAll("[data-theme-toggle]");
    function syncLabels() {
      var label = root.getAttribute("data-theme") === "light" ? "Switch to dark mode" : "Switch to light mode";
      for (var i = 0; i < buttons.length; i++) buttons[i].setAttribute("aria-label", label);
    }
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].addEventListener("click", function () {
        var next = root.getAttribute("data-theme") === "light" ? "dark" : "light";
        apply({ mode: next });
        syncLabels();
        try { localStorage.setItem(STORAGE_KEY, next); } catch (e) { /* Storage can be unavailable; the current theme still works. */ }
      });
    }
    syncLabels();
  });
})();
