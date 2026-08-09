/* Reproduces the "side pane won't close" report against the built app, using
   real trusted mouse clicks and computed styles rather than the .hidden
   property — the property can read true while the element is still painted.

   node test/repro-drawer.mjs                                                */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = join(HERE, '..', 'dist', 'UltimateListMaker.html');
const CHROME = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
].find(existsSync);

const PORT = 9300 + Math.floor(Math.random() * 90);
const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${join(tmpdir(), 'ulm-repro-' + PORT)}`,
  'about:blank',
], { stdio: 'ignore' });

const sleep = ms => new Promise(r => setTimeout(r, ms));

try {
  let wsUrl;
  for (let i = 0; i < 120; i++) {
    try {
      const l = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const p = l.find(t => t.type === 'page' && t.webSocketDebuggerUrl);
      if (p) { wsUrl = p.webSocketDebuggerUrl; break; }
    } catch {}
    await sleep(100);
  }
  const sock = new WebSocket(wsUrl);
  const pending = new Map();
  let id = 1;
  sock.addEventListener('message', e => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) {
      const { resolve, reject } = pending.get(m.id);
      pending.delete(m.id);
      m.error ? reject(new Error(m.error.message)) : resolve(m.result);
    }
  });
  await new Promise(r => sock.addEventListener('open', r, { once: true }));
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = id++; pending.set(i, { resolve: res, reject: rej });
    sock.send(JSON.stringify({ id: i, method, params }));
  });
  const evaluate = async expression => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: pathToFileURL(APP).href });
  for (let i = 0; i < 100; i++) {
    if (await evaluate(`document.readyState === 'complete' && !!window.State`)) break;
    await sleep(100);
  }
  await sleep(400);

  await evaluate(`(() => { try { localStorage.clear(); } catch(e){} loadSampleData(); return 1; })()`);
  await sleep(200);

  /* --- open the drawer by clicking a real card --- */
  const cardBox = await evaluate(`
    (() => { const c = document.querySelector('.board .card-name');
      const r = c.getBoundingClientRect();
      return { x: Math.round(r.x + r.width/2), y: Math.round(r.y + r.height/2) }; })()`);

  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', { type, x: cardBox.x, y: cardBox.y, button: 'left', clickCount: 1 });
  }
  await sleep(300);

  const afterOpen = await evaluate(`
    (() => { const d = document.querySelector('#drawer');
      return { hiddenProp: d.hidden, display: getComputedStyle(d).display,
               visibleWidth: d.getBoundingClientRect().width }; })()`);
  console.log('after clicking a card :', JSON.stringify(afterOpen));

  /* --- now click the X --- */
  const xBox = await evaluate(`
    (() => { const b = document.querySelector('#drawer .modal-x');
      if (!b) return null;
      const r = b.getBoundingClientRect();
      return { x: Math.round(r.x + r.width/2), y: Math.round(r.y + r.height/2) }; })()`);
  console.log('X button box         :', JSON.stringify(xBox));

  // What actually sits under that point? If it is not the X, something overlays it.
  const topEl = await evaluate(`
    (() => { const e = document.elementFromPoint(${xBox.x}, ${xBox.y});
      return e ? (e.tagName + '.' + (e.getAttribute('class') || '') + ' inside #' + (e.closest('[id]')?.id || '?')) : 'nothing'; })()`);
  console.log('element at X point   :', topEl);

  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', { type, x: xBox.x, y: xBox.y, button: 'left', clickCount: 1 });
  }
  await sleep(400);

  const afterClose = await evaluate(`
    (() => { const d = document.querySelector('#drawer'), s = document.querySelector('#scrim');
      return { drawerHiddenProp: d.hidden, drawerDisplay: getComputedStyle(d).display,
               drawerWidth: d.getBoundingClientRect().width,
               scrimHiddenProp: s.hidden, scrimDisplay: getComputedStyle(s).display }; })()`);
  console.log('after clicking the X :', JSON.stringify(afterClose));

  /* --- the same trap on the other .hidden-toggled panels --- */
  const others = await evaluate(`
    (() => {
      const out = {};
      for (const sel of ['#filterPanel', '#bulkbar', '#drawer', '#scrim']) {
        const n = document.querySelector(sel);
        n.hidden = true;
        out[sel] = getComputedStyle(n).display;
      }
      return out;
    })()`);
  console.log('\ncomputed display while .hidden = true:');
  for (const [k, v] of Object.entries(others)) {
    console.log(`  ${k.padEnd(14)} ${v}${v === 'none' ? '' : '   <-- still visible!'}`);
  }

  sock.close();
} finally {
  chrome.kill();
}
