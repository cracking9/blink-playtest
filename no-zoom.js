'use strict';
// Game Workshop no-zoom.js: every game page includes this (docs/GAME-STANDARD.md section 5).
// Peter, 13 Dec 2026: "Blink did the text zoom in thing while testing it on mobile. Fix and ensure no future game does that".
// Copy this file into the game (keep the name) and load it first in <head>; test/no-zoom-check.mjs checks every game.
//
// What zooms a game page on a phone, and what stops each one:
// 1. iOS enlarges text when the phone turns sideways  -> text-size-adjust: 100%
// 2. iOS ignores user-scalable=no for pinch (iOS 10+)  -> cancel gesturestart/change/end
// 3. double tap zooms                                   -> touch-action: manipulation (quick taps on buttons still all count)
// 4. long press shows the text loupe, selection, menu   -> user-select: none, -webkit-touch-callout: none, cancel selectstart/contextmenu
// 5. focusing a text field under 16 px zooms in         -> fields are 16 px or larger
// 6. holding a touch control still brings up Chrome's long-press loupe/selection on Android, because cancelling
//    pointerdown does not cancel the touch's own long press (Peter, 13 Dec 2026: "Holding down left still did the text zoom
//    thing")                                            -> mark hold controls data-hold: their touchstart is cancelled
//    (pointer events still arrive, but a click never does, so never put data-hold on a button that uses click);
//    any stray selection outside a text field is cleared at once
// Text fields, links and selects keep working: taps on them are never cancelled.
(function () {
  if (window.__noZoom) return;
  window.__noZoom = true;
  const meta = document.querySelector('meta[name="viewport"]') || document.head.appendChild(Object.assign(document.createElement('meta'), { name: 'viewport' }));
  meta.content = 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover';
  const css = document.createElement('style');
  css.id = 'no-zoom';
  css.textContent =
    'html{-webkit-text-size-adjust:100%;text-size-adjust:100%;touch-action:manipulation}' +
    'body{-webkit-user-select:none;user-select:none;-webkit-touch-callout:none}' +
    'input,textarea,select{font-size:max(16px,1em);-webkit-user-select:text;user-select:text}';
  document.head.appendChild(css);
  const isField = t => t && t.closest && t.closest('input, textarea, select, [contenteditable="true"]');
  const guard = e => { if (!isField(e.target) && e.cancelable !== false) e.preventDefault(); };
  for (const type of ['gesturestart', 'gesturechange', 'gestureend']) document.addEventListener(type, e => e.preventDefault(), { passive: false });
  for (const type of ['selectstart', 'contextmenu', 'dblclick']) document.addEventListener(type, guard, { passive: false });
  document.addEventListener('touchstart', e => { const t = e.target; if (t && t.closest && t.closest('[data-hold]') && !isField(t) && e.cancelable !== false) e.preventDefault(); }, { passive: false });
  document.addEventListener('selectionchange', () => { const sel = window.getSelection && window.getSelection(); if (sel && sel.rangeCount && !sel.isCollapsed && !isField(sel.anchorNode && (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement))) sel.removeAllRanges(); });
  document.addEventListener('touchmove', e => { if (e.touches && e.touches.length > 1) e.preventDefault(); }, { passive: false });
})();
