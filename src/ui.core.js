/* ============================================================
   Shared UI primitives: DOM helpers, toasts, popup menus,
   modals, confirm dialogs, file download.
   ============================================================ */

const $  = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

/** el('div.card', {onclick}, [children]) — the workhorse. */
function el(spec, props = {}, children = []) {
  const [tagAndId, ...classes] = String(spec).split('.');
  const [tag, id] = tagAndId.split('#');
  const node = document.createElement(tag || 'div');
  if (id) node.id = id;
  if (classes.length) node.className = classes.join(' ');

  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    // draggable must go through the attribute: node.draggable = 'false' assigns
    // a truthy string and silently makes the element draggable.
    if (k === 'draggable') node.setAttribute('draggable', v === true || v === 'true' ? 'true' : 'false');
    else if (k === 'class') node.className += (node.className ? ' ' : '') + v;
    else if (k === 'style') Object.assign(node.style, v);
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k === 'html') node.innerHTML = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k in node && k !== 'list' && typeof v !== 'object') node[k] = v;
    else node.setAttribute(k, v === true ? '' : v);
  }

  for (const c of [].concat(children)) {
    // Children are written as `cond && el(...)` all over this file, so a false
    // condition arrives as whatever `cond` was — `0` from `list.length &&`,
    // `''` from an empty string. Rendering those put a literal "0" on every
    // card. Real content is always a Node or a non-empty string.
    if (!c) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

/** Inline SVG icon by name. */
function icon(name, cls = 'ico') {
  const paths = {
    plus:     '<path d="M12 5v14M5 12h14"/>',
    x:        '<path d="M18 6 6 18M6 6l12 12"/>',
    check:    '<path d="m20 6-11 11-5-5"/>',
    dots:     '<circle cx="12" cy="5" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="12" cy="19" r="1.6"/>',
    chevron:  '<path d="m6 9 6 6 6-6"/>',
    left:     '<path d="m15 18-6-6 6-6"/>',
    right:    '<path d="m9 18 6-6-6-6"/>',
    trash:    '<path d="M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2m2 0v12a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V7"/>',
    edit:     '<path d="M4 20h4L20 8a2.8 2.8 0 0 0-4-4L4 16Z"/>',
    users:    '<circle cx="9" cy="8" r="3.2"/><path d="M2 20a7 7 0 0 1 14 0"/><path d="M17 11a3 3 0 1 0-1-5.8M18 20a6 6 0 0 0-2-4.5"/>',
    board:    '<rect x="3" y="4" width="6" height="16" rx="1.5"/><rect x="11" y="4" width="6" height="10" rx="1.5"/><rect x="19" y="4" width="2" height="6" rx="1"/>',
    upload:   '<path d="M12 3v12m0-12 4 4m-4-4-4 4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>',
    file:     '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Zm0 0v5h5"/>',
    sortUp:   '<path d="m6 14 6-6 6 6"/>',
    sortDown: '<path d="m6 10 6 6 6-6"/>',
    move:     '<path d="M5 9h11m0 0-3-3m3 3-3 3"/><path d="M19 15H8m0 0 3 3m-3-3 3-3"/>',
    print:    '<path d="M6 9V3h12v6M6 18H4v-6h16v6h-2"/><rect x="8" y="14" width="8" height="7" rx="1"/>',
  };
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', cls);
  svg.innerHTML = paths[name] || '';
  return svg;
}

/* ---------- toasts ---------- */

function toast(message, kind = '', ms = 5000, action = null) {
  const node = el('div.toast' + (kind ? '.is-' + kind : ''), {}, [
    el('span', { text: message }),
    action && el('button', { text: action.label, onclick: () => { node.remove(); action.run(); } }),
  ]);
  $('#toasts').append(node);
  if (ms) setTimeout(() => node.remove(), ms);
  return node;
}

/* Saving is automatic and essentially always fine, so it stays out of the way:
   nothing is shown when all is well, "Saving…" only if a save is actually
   taking a noticeable moment, and a loud message only when something failed.
   A permanent "Saved" badge just made testers wonder what it wanted from them. */
let saveStateTimer = null;

function setSaveState(kind) {
  const node = $('#saveState');
  if (!node) return;
  clearTimeout(saveStateTimer);
  node.classList.toggle('is-error', kind === 'error');
  node.classList.toggle('is-saving', kind === 'saving');

  if (kind === 'error') {
    node.hidden = false;
    node.textContent = 'Not saved';
    return;
  }
  if (kind === 'saving') {
    saveStateTimer = setTimeout(() => {
      node.hidden = false;
      node.textContent = 'Saving…';
    }, 800);
    return;
  }
  node.hidden = true;
  node.textContent = '';
}

/* ---------- popup menu ---------- */

let openMenuNode = null;
let menuDismiss = null;

function closeMenu() {
  // Tearing the dismiss listener down here is essential — see openPopupMenu.
  if (menuDismiss) {
    document.removeEventListener('mousedown', menuDismiss);
    menuDismiss = null;
  }
  if (openMenuNode) { openMenuNode.remove(); openMenuNode = null; }
}

/**
 * @param {HTMLElement|{x,y}} anchor  element to hang the menu off, or a point
 * @param {Array} items  {label, icon, swatch, onClick, checked, danger, disabled} | 'sep' | {header}
 */
function openPopupMenu(anchor, items) {
  closeMenu();
  const menu = el('div.menu');

  for (const item of items) {
    if (item === 'sep') { menu.append(el('div.menu-sep')); continue; }
    if (item?.header) { menu.append(el('div.menu-label', { text: item.header })); continue; }
    if (!item) continue;

    const btn = el('button', {
      type: 'button',
      disabled: !!item.disabled,
      class: item.danger ? 'danger' : '',
      onclick: e => { e.stopPropagation(); closeMenu(); item.onClick?.(); },
    });
    if (item.swatch) btn.append(el('span.swatch', { style: { background: item.swatch } }));
    else if (item.icon) btn.append(icon(item.icon));
    btn.append(el('span', { text: item.label }));
    if (item.checked) btn.append(icon('check', 'ico check'));
    menu.append(btn);
  }

  document.body.append(menu);

  // Position below the anchor, flipping/clamping to stay on screen.
  const pad = 6;
  const rect = anchor instanceof Element
    ? anchor.getBoundingClientRect()
    : { left: anchor.x, right: anchor.x, top: anchor.y, bottom: anchor.y, width: 0, height: 0 };
  const mw = menu.offsetWidth, mh = menu.offsetHeight;
  let x = Math.min(rect.left, window.innerWidth - mw - pad);
  let y = rect.bottom + 4;
  if (y + mh > window.innerHeight - pad) y = Math.max(pad, rect.top - mh - 4);
  menu.style.left = Math.max(pad, x) + 'px';
  menu.style.top = y + 'px';

  openMenuNode = menu;

  // Dismiss on a mousedown outside the menu. This listener is bound to THIS
  // menu and must be removed by closeMenu, otherwise a leftover listener from
  // a previous menu fires on the next mousedown and tears down whichever menu
  // is open now — killing the click before it lands. That is precisely what
  // stopped "Move to…" (a menu opened from inside a menu) from doing anything.
  const dismiss = e => { if (!menu.contains(e.target)) closeMenu(); };
  menuDismiss = dismiss;
  // Deferred so the mousedown of the click that opened this menu misses it.
  // The guard covers the menu being closed or replaced before that happens.
  setTimeout(() => {
    if (menuDismiss === dismiss) document.addEventListener('mousedown', dismiss);
  });

  return menu;
}

/* ---------- modal ---------- */

let openModals = [];

/**
 * @param {{title, body, foot, wide, onClose}} opts
 * @returns {{root, close, setBody, setFoot, setTitle}}
 */
function openModal({ title, body, foot, wide = false, onClose } = {}) {
  const bodyWrap = el('div.modal-body');
  const footWrap = el('div.modal-foot');
  const titleNode = el('h2', { text: title || '' });

  const modal = el('div.modal' + (wide ? '.wide' : ''), { role: 'dialog', 'aria-modal': 'true' }, [
    el('div.modal-head', {}, [titleNode, el('button.modal-x', { type: 'button', 'aria-label': 'Close', onclick: () => close() }, [icon('x')])]),
    bodyWrap,
    footWrap,
  ]);

  const scrim = el('div.modal-scrim', {
    onmousedown: e => { if (e.target === scrim) close(); },
  }, [modal]);

  const api = {
    root: modal, close,
    setTitle: t => { titleNode.textContent = t; },
    setBody: c => { bodyWrap.replaceChildren(); [].concat(c).forEach(n => n && bodyWrap.append(n)); bodyWrap.scrollTop = 0; },
    setFoot: c => {
      const nodes = [].concat(c).filter(Boolean);
      footWrap.replaceChildren(...nodes);
      // Multi-step dialogs (the import wizard) open with no footer and fill it
      // in per step, so it starts detached — put it back, or the buttons exist
      // only in a node that was never in the document.
      if (!nodes.length) footWrap.remove();
      else if (!footWrap.isConnected) modal.append(footWrap);
    },
  };
  if (body) api.setBody(body);
  if (foot) api.setFoot(foot); else footWrap.remove();

  $('#modalRoot').append(scrim);
  openModals.push(api);
  setTimeout(() => (modal.querySelector('input,select,textarea,button:not(.modal-x)'))?.focus(), 30);

  function close() {
    scrim.remove();
    openModals = openModals.filter(m => m !== api);
    onClose?.();
  }
  return api;
}

function confirmDialog({ title, message, confirmLabel = 'Confirm', danger = false }) {
  return new Promise(resolve => {
    let done = false;
    const finish = v => { if (!done) { done = true; resolve(v); } };
    const m = openModal({
      title,
      body: el('p', { text: message, style: { margin: '0', color: 'var(--muted)' } }),
      foot: [
        el('div.spacer'),
        el('button.btn', { type: 'button', text: 'Cancel', onclick: () => { finish(false); m.close(); } }),
        el('button.btn' + (danger ? '.btn-danger' : '.btn-primary'), { type: 'button', text: confirmLabel, onclick: () => { finish(true); m.close(); } }),
      ],
      onClose: () => finish(false),
    });
  });
}

/** Simple prompt replacement that matches the app's look. */
function promptDialog({ title, label, value = '', placeholder = '', confirmLabel = 'Save' }) {
  return new Promise(resolve => {
    let done = false;
    const finish = v => { if (!done) { done = true; resolve(v); } };
    const input = el('input', { type: 'text', value, placeholder });
    const submit = () => { const v = input.value.trim(); if (v) { finish(v); m.close(); } else input.focus(); };
    input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
    const m = openModal({
      title,
      body: el('div.field-row', {}, [label && el('label', { text: label }), input]),
      foot: [el('div.spacer'), el('button.btn', { type: 'button', text: 'Cancel', onclick: () => { finish(null); m.close(); } }),
             el('button.btn.btn-primary', { type: 'button', text: confirmLabel, onclick: submit })],
      onClose: () => finish(null),
    });
    setTimeout(() => { input.focus(); input.select(); }, 30);
  });
}

/* ---------- misc ---------- */

function download(blobOrText, filename, mime = 'text/plain;charset=utf-8') {
  const blob = blobOrText instanceof Blob ? blobOrText : new Blob([blobOrText], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

const slug = s => String(s || 'workspace').replace(/[^\w\-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'workspace';
const stamp = () => new Date().toISOString().slice(0, 10);
const plural = (n, one, many) => `${n} ${n === 1 ? one : (many || one + 's')}`;

const listColorVar = i => `var(--c${((i % LIST_COLORS) + LIST_COLORS) % LIST_COLORS})`;
const listTintVar  = i => `var(--c${((i % LIST_COLORS) + LIST_COLORS) % LIST_COLORS}b)`;
