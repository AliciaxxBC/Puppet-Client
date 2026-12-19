/* Puppet Client centralized layer priorities.
 * One source of truth for stacking order:
 * - Text Overlay and full-screen task overlays sit above the Puppet Client menu.
 * - The repeating screen watermark sits above game/Blindness/Words but below the Puppet Client menu.
 * - The Puppet Client menu sits above Blindness effects and Words presentation.
 * - Request popups and dialogs sit above the menu.
 * - Startup error badge stays highest.
 */
(() => {
  "use strict";
  const ROOT = window;
  const LAYERS = Object.freeze({
    GAME: 0,
    BLINDNESS: 2147483000,
    WORDS: 2147483100,
    WATERMARK: 2147483200,
    PANEL: 2147483300,
    TEXT_OVERLAY: 2147483360,
    POPUP: 2147483400,
    TYPE_OVERLAY: 2147483600,
    ERROR_BADGE: 2147483647
  });
  ROOT.PuppetClientLayers = LAYERS;
  console.info("[Puppet Client Layers] Centralized stacking order ready.");
})();
