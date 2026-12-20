'use strict';
/**
 * VeilCrypt Browser — professional inline SVG icon set (original paths).
 * One consistent style: 24x24 grid, 1.8px round stroke, currentColor.
 * No emoji anywhere in the UI. Usage: VeilIcons.icon('shield', 'icon-lg')
 * or <button data-icon="back" aria-label="Back"></button> + hydrate().
 */
(function (global) {
  const P = {
    back: '<path d="M14.5 5.5 8 12l6.5 6.5"/>',
    forward: '<path d="m9.5 5.5 6.5 6.5-6.5 6.5"/>',
    reload: '<path d="M20 12a8 8 0 1 1-2.3-5.7"/><path d="M20 3.8V8h-4.2"/>',
    stop: '<path d="M6 6l12 12M18 6 6 18"/>',
    close: '<path d="M6 6l12 12M18 6 6 18"/>',
    home: '<path d="m4 11 8-7 8 7"/><path d="M6 9.5V20h4.5v-5.5h3V20H18V9.5"/>',
    lock: '<rect x="5" y="11" width="14" height="9.5" rx="2"/><path d="M8.5 11V8a3.5 3.5 0 0 1 7 0v3"/><circle cx="12" cy="15.7" r="1.15" fill="currentColor" stroke="none"/>',
    unlock: '<rect x="5" y="11" width="14" height="9.5" rx="2"/><path d="M8.5 11V8a3.5 3.5 0 0 1 6.9-.8"/><circle cx="12" cy="15.7" r="1.15" fill="currentColor" stroke="none"/>',
    star: '<path d="m12 3.6 2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8L3.6 9.7l5.8-.8z"/>',
    'star-filled': '<path fill="currentColor" stroke="none" d="m12 3.6 2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8L3.6 9.7l5.8-.8z"/>',
    shield: '<path d="M12 3.2 19 5.8v6c0 4.4-2.9 7.4-7 9-4.1-1.6-7-4.6-7-9v-6z"/><path d="m8.8 11.8 2.2 2.2 4.2-4.4"/>',
    tor: '<circle cx="12" cy="14.5" r="6"/><path d="M12 8.5c0-2.8 1.8-4.2 4.2-4.9-.3 2.6-1.7 4.3-4.2 4.9Z"/><path d="M8.6 12.2a4.4 4.4 0 0 1 6.8 0M8.6 16.8a4.4 4.4 0 0 0 6.8 0"/>',
    ghost: '<path d="M6 20.5v-8a6 6 0 0 1 12 0v8l-3-2.4-3 2.4-3-2.4z"/><circle cx="9.6" cy="11.5" r="1.05" fill="currentColor" stroke="none"/><circle cx="14.4" cy="11.5" r="1.05" fill="currentColor" stroke="none"/>',
    download: '<path d="M12 4v10.5m0 0L8 10.8m4 3.7 4-3.7"/><path d="M4.5 19.5h15"/>',
    warning: '<path d="M12 4 21 20H3z"/><path d="M12 10v4.2"/><circle cx="12" cy="17.1" r="1.05" fill="currentColor" stroke="none"/>',
    menu: '<path d="M4.5 7h15M4.5 12h15M4.5 17h15"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    minus: '<path d="M5 12h14"/>',
    pin: '<path d="M9 4h6l-.8 5.2L17.5 13H6.5l3.3-3.8z"/><path d="M12 13v7"/>',
    split: '<rect x="4" y="5" width="16" height="14" rx="2"/><path d="M12 5v14"/>',
    notes: '<rect x="4" y="4.5" width="16" height="15" rx="2"/><path d="M9.5 4.5v15M13 9h4M13 13h4"/>',
    fullscreen: '<path d="M4.5 9.5v-5h5M14.5 4.5h5v5M19.5 14.5v5h-5M9.5 19.5h-5v-5"/>',
    'fullscreen-exit': '<path d="M9.5 4.5v5h-5M19.5 9.5h-5v-5M14.5 19.5v-5h5M4.5 14.5h5v5"/>',
    settings: '<circle cx="12" cy="12" r="3.2"/><path d="M12 3.5v2.6M12 17.9v2.6M3.5 12h2.6M17.9 12h2.6M6 6l1.8 1.8M16.2 16.2 18 18M18 6l-1.8 1.8M7.8 16.2 6 18"/>',
    history: '<path d="M4.5 12a7.5 7.5 0 1 1 2.2 5.3"/><path d="M4.3 12H2.8m1.7 0 1-3.4"/><path d="M12 8.5V12l2.6 1.7"/>',
    bookmark: '<path d="M7 4.5h10V20l-5-3.6L7 20z"/>',
    find: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>',
    print: '<path d="M7 8V4.5h10V8"/><rect x="4.5" y="8" width="15" height="8" rx="1.8"/><path d="M7 13.5h10V20H7z"/>',
    camera: '<path d="M4 8.5h3l1.8-2.5h6.4L17 8.5h3V19H4z"/><circle cx="12" cy="13.5" r="3.4"/>',
    reader: '<path d="M12 6.5C10 4.8 7.2 4.3 4.5 4.8v13.7c2.7-.5 5.5 0 7.5 1.7 2-1.7 4.8-2.2 7.5-1.7V4.8c-2.7-.5-5.5 0-7.5 1.7z"/><path d="M12 6.5v13.7"/>',
    globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.4 2.3 3.6 5.2 3.6 8.5s-1.2 6.2-3.6 8.5c-2.4-2.3-3.6-5.2-3.6-8.5s1.2-6.2 3.6-8.5Z"/>',
    folder: '<path d="M3.5 7a1.5 1.5 0 0 1 1.5-1.5h4l2 2.5h8A1.5 1.5 0 0 1 20.5 9.5v8A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z"/>',
    check: '<path d="m4.5 12.5 5 5L19.5 6.5"/>',
    refresh: '<path d="M19.5 8.5A8 8 0 0 0 5.6 6L4 7.6M4.5 15.5A8 8 0 0 0 18.4 18L20 16.4"/><path d="M4 3.8v4h4M20 20.2v-4h-4"/>',
    update: '<circle cx="12" cy="12" r="8.5"/><path d="M12 16.5v-9m0 0L8.8 10.7M12 7.5l3.2 3.2"/>',
    help: '<circle cx="12" cy="12" r="8.5"/><path d="M9.6 9.3A2.6 2.6 0 1 1 12 12.6v1.2"/><circle cx="12" cy="17" r="1.05" fill="currentColor" stroke="none"/>',
    command: '<rect x="4" y="5" width="16" height="14" rx="2"/><path d="m7.5 9.5 3 2.5-3 2.5M12.5 15h4.5"/>',
    'chevron-down': '<path d="m6 9.5 6 6 6-6"/>',
    'chevron-up': '<path d="m6 14.5 6-6 6 6"/>',
    layers: '<path d="m12 4 8.5 4.5L12 13 3.5 8.5z"/><path d="m4.5 13 7.5 4 7.5-4"/>',
    duplicate: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4.8A1.8 1.8 0 0 1 3 13.2V5.8A1.8 1.8 0 0 1 4.8 4h7.4A1.8 1.8 0 0 1 14 5.8V7"/>',
    undo: '<path d="M8.5 6 4.8 9.7 8.5 13.4"/><path d="M5 9.7h8a6 6 0 0 1 0 12h-3"/>',
    link: '<path d="M10 14.5a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 1 0-6.4-6.4l-1.5 1.5"/><path d="M14 9.5a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 1 0 6.4 6.4l1.5-1.5"/>',
    doc: '<path d="M7 3.5h7L19 8.5v12H7z"/><path d="M14 3.5v5h5M10 13h5M10 16.5h5"/>',
    trash: '<path d="M4.5 6.5h15M9.5 6V4.5h5V6M6.5 6.5l1 13h9l1-13M10 10.5v6M14 10.5v6"/>',
    moon: '<path d="M19.5 14.5A8.2 8.2 0 1 1 9.5 4.5a6.6 6.6 0 0 0 10 10Z"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 3v2.2M12 18.8V21M3 12h2.2M18.8 12H21M5.6 5.6l1.6 1.6M16.8 16.8l1.6 1.6M18.4 5.6l-1.6 1.6M7.2 16.8l-1.6 1.6"/>',
    monitor: '<rect x="3.5" y="5" width="17" height="12" rx="2"/><path d="M9.5 20.5h5M12 17v3.5"/>',
    key: '<circle cx="8" cy="15.5" r="4.5"/><path d="m11.2 12.3 8.3-8.3M16.5 7.5l3 3M13.8 10.2l2.4 2.4"/>',
    pencil: '<path d="M15.5 5.5a2.4 2.4 0 0 1 3.4 3.4L9 18.8 4.8 20l1.2-4.2z"/>',
    'zoom-in': '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5M11 8.2v5.6M8.2 11h5.6"/>',
    'zoom-out': '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5M8.2 11h5.6"/>',
    clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
    save: '<path d="M5.5 4.5h11L20 8v11.5H5.5z"/><path d="M8.5 4.5v5h7v-5M8.5 19.5v-6h7v6"/>',
  };

  function icon(name, cls) {
    const body = P[name] || P.globe;
    return '<svg class="vc-icon' + (cls ? ' ' + cls : '') + '" viewBox="0 0 24 24" fill="none" ' +
      'stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" ' +
      'aria-hidden="true" focusable="false">' + body + '</svg>';
  }

  /** Fill every [data-icon] element with its SVG; keeps label spans intact. */
  function hydrate(root) {
    (root || document).querySelectorAll('[data-icon]').forEach((el) => {
      const slot = el.querySelector('[data-icon-slot]') || el;
      slot.innerHTML = icon(el.dataset.icon, el.dataset.iconClass || '');
    });
  }

  global.VeilIcons = { icon, hydrate, names: Object.keys(P) };
})(window);
