/* Reproduces "Move to… does nothing" with REAL mouse events. The bug depends
   on mousedown ordering between a menu and the menu it opens, which
   element.click() cannot exercise — that is why the suite missed it.

   node test/repro-moveto.mjs                                                */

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

const PORT = 9200 + Math.floor(Math.random() * 90);
const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${join(tmpdir(), 'ulm-mv-' + PORT)}`,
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
  const pendingReq = new Map();
  let id = 1;
  sock.addEventListener('message', e => {
    const m = JSON.parse(e.data);
    if (m.id && pendingReq.has(m.id)) {
      const { resolve, reject } = pendingReq.get(m.id);
      pendingReq.delete(m.id);
      m.error ? reject(new Error(m.error.message)) : resolve(m.result);
    }
  });
  await new Promise(r => sock.addEventListener('open', r, { once: true }));
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = id++; pendingReq.set(i, { resolve: res, reject: rej });
    sock.send(JSON.stringify({ id: i, method, params }));
  });
  const ev = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  /** A real press+release, the way a person clicks. */
  const realClick = async (x, y) => {
    for (const type of ['mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
    }
    await sleep(120);
  };
  const centreOf = async selectorExpr => ev(`
    (() => { const n = ${selectorExpr};
      if (!n) return null;
      const r = n.getBoundingClientRect();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), text: n.textContent.trim() }; })()`);

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: pathToFileURL(APP).href });
  for (let i = 0; i < 100; i++) {
    if (await ev(`document.readyState === 'complete' && !!window.State`)) break;
    await sleep(100);
  }
  await sleep(400);

  await ev(`(() => { try { localStorage.clear(); } catch(e){} loadSampleData();
    currentView = 'people'; syncTabs(); render(); return 1; })()`);
  await sleep(250);

  const target = await ev(`(() => { const p = State.people[0]; return { id: p.id, name: personName(p), list: p.list }; })()`);
  console.log('target person       :', JSON.stringify(target));

  /* 1. open the row menu */
  const dots = await centreOf(`document.querySelector('.ptable tbody tr .btn')`);
  await realClick(dots.x, dots.y);
  console.log('row menu open       :', await ev(`!!document.querySelector('.menu')`));

  /* 2. click "Move to…" — this opens a second menu */
  const moveItem = await centreOf(
    `Array.from(document.querySelectorAll('.menu button')).find(b => /Move to/.test(b.textContent))`);
  if (!moveItem) throw new Error('no "Move to…" item in the row menu');
  await realClick(moveItem.x, moveItem.y);
  await sleep(200);

  const secondMenu = await ev(`
    (() => { const m = document.querySelector('.menu');
      return m ? Array.from(m.querySelectorAll('button')).map(b => b.textContent.trim()) : null; })()`);
  console.log('move menu items     :', JSON.stringify(secondMenu));
  if (!secondMenu) throw new Error('the move menu never appeared');

  /* 3. pick a list from that second menu */
  const listName = await ev(`State.lists[1].name`);
  const listItem = await centreOf(
    `Array.from(document.querySelectorAll('.menu button')).find(b => b.textContent.trim().startsWith(${JSON.stringify(listName)}))`);
  if (!listItem) throw new Error('target list not offered: ' + listName);
  console.log('clicking            :', JSON.stringify(listItem.text));

  await realClick(listItem.x, listItem.y);
  await sleep(300);

  const after = await ev(`
    (() => { const p = getPerson(${JSON.stringify(target.id)});
      return { list: p.list, listName: getList(p.list)?.name ?? null,
               menuStillOpen: !!document.querySelector('.menu') }; })()`);
  console.log('after clicking      :', JSON.stringify(after));

  console.log('\nverdict:', after.listName === listName
    ? 'WORKS — the person moved.'
    : `BROKEN — expected "${listName}", person is ${after.listName ? '"' + after.listName + '"' : 'still unassigned'}.`);

  sock.close();
} finally {
  chrome.kill();
}
