/* Decides one question: can a file:// page use the File System Access API?
   Without a user gesture Chrome throws SecurityError regardless, so this
   dispatches a *trusted* click via CDP and watches what happens.

     - picker opens (call hangs)  -> API is available from file://
     - SecurityError / NotAllowed -> blocked for this origin

   node test/fsa-gesture.mjs                                                 */

import { spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const CHROME = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
].find(existsSync);

const PAGE = join(tmpdir(), 'ulm-fsa-test.html');
writeFileSync(PAGE, `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>
<button id="go" style="position:fixed;left:0;top:0;width:400px;height:200px;font-size:20px">Save</button>
<script>
  window.__result = 'not-clicked';
  document.getElementById('go').addEventListener('click', async () => {
    window.__result = 'clicked, awaiting picker…';
    try {
      const h = await window.showSaveFilePicker({ suggestedName: 'roster.json' });
      window.__result = 'RESOLVED with a handle: ' + h.name;
    } catch (e) {
      window.__result = 'REJECTED ' + e.name + ': ' + e.message;
    }
  });
</script></body></html>`);

const PORT = 9500 + Math.floor(Math.random() * 90);
const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${join(tmpdir(), 'ulm-fsa-' + PORT)}`,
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

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Page.navigate', { url: pathToFileURL(PAGE).href });
  for (let i = 0; i < 100; i++) {
    const r = await send('Runtime.evaluate', { expression: `document.readyState === 'complete'`, returnByValue: true });
    if (r.result.value) break;
    await sleep(100);
  }
  await sleep(200);

  const origin = await send('Runtime.evaluate', { expression: 'location.origin', returnByValue: true });
  console.log('origin:', origin.result.value);

  // A trusted click, exactly as a real user would produce.
  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', { type, x: 100, y: 80, button: 'left', clickCount: 1 });
  }

  await sleep(2500);
  const r = await send('Runtime.evaluate', { expression: 'window.__result', returnByValue: true });
  const out = r.result.value;
  console.log('result :', out);

  // AbortError means the picker was actually shown and then dismissed — which
  // headless always does, having no UI. That is a PASS: an origin-blocked API
  // throws SecurityError even when a gesture is present.
  console.log('\nverdict:', /awaiting picker|RESOLVED|AbortError/.test(out)
    ? 'AVAILABLE on file:// — got past the gesture gate and opened a picker.'
    : /not-clicked/.test(out)
      ? 'INCONCLUSIVE — the click never landed.'
      : 'BLOCKED on file:// — ' + out);

  sock.close();
} finally {
  chrome.kill();
}
