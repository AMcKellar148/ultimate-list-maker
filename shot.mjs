/* Dev helper: screenshots the built app in a chosen state, via the Chrome
   DevTools Protocol.

   node shot.mjs --name board --width 1400 --height 860 --theme light \
                 --eval "loadSampleData()"

   KNOWN LIMITATION on this machine: headless Chrome paints only
   (viewport width - 380px), whatever combination of --window-size,
   --force-device-scale-factor, screenWidth override, clip and
   captureBeyondViewport is used — so the right-hand ~380px of the capture is
   always blank. Add 380 to --width to get the region you actually want, and
   remember the layout is that much wider than what you see. For checking
   whether elements are positioned correctly, prefer measuring
   getBoundingClientRect over reading the image.                             */

import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));

const args = {};
for (let i = 2; i < process.argv.length; i += 2) args[process.argv[i].replace(/^--/, '')] = process.argv[i + 1];

const name   = args.name   ?? 'shot';
const width  = +(args.width  ?? 1500);
const height = +(args.height ?? 940);
const theme  = args.theme  ?? 'light';
const evalJs = args.eval   ?? '';
const target = args.file   ?? join(HERE, 'dist', 'UltimateListMaker.html');
const fullPage = args.full === '1';

const CHROME = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
].find(existsSync);
if (!CHROME) { console.error('Need Chrome or Edge.'); process.exit(1); }
if (!existsSync(target)) { console.error('Run build.ps1 first — no ' + target); process.exit(1); }

const PORT = 9400 + Math.floor(Math.random() * 400);
const profile = join(tmpdir(), 'ulm-cdp-' + PORT);

const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run',
  '--disable-extensions', '--hide-scrollbars',
  // Deliberately no --window-size: on a scaled display the compositor surface
  // ends up narrower than whatever we ask for, and anything past it never gets
  // painted. The default surface is ~1120px, so keep --width at or below that.
  '--force-device-scale-factor=1',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  'about:blank',
], { stdio: 'ignore' });

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function findTarget() {
  for (let i = 0; i < 120; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const page = list.find(t => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) return page.webSocketDebuggerUrl;
    } catch { /* not up yet */ }
    await sleep(100);
  }
  throw new Error('Chrome never exposed a debuggable page.');
}

let nextId = 1;
function connect(url) {
  const ws = new WebSocket(url);
  const pending = new Map();
  const events = [];
  ws.addEventListener('message', ev => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
    } else if (msg.method) events.push(msg);
  });
  const ready = new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', rej, { once: true });
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
  return { ws, send, ready, events };
}

try {
  const cdp = connect(await findTarget());
  await cdp.ready;

  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: 1, mobile: false,
    // Without an explicit screen size Chrome clamps the paint surface to the
    // host display, silently cropping the right-hand side of the capture.
    screenWidth: width, screenHeight: height, positionX: 0, positionY: 0,
  });

  await cdp.send('Page.navigate', { url: pathToFileURL(target).href });

  // Wait for the app to have booted, not merely for the document to parse.
  for (let i = 0; i < 100; i++) {
    const { result } = await cdp.send('Runtime.evaluate', {
      expression: `document.readyState === 'complete' && !!document.querySelector('#view')`,
      returnByValue: true,
    });
    if (result.value) break;
    await sleep(100);
  }
  await sleep(250);

  const boot = `
    (function () {
      try { localStorage.clear(); } catch (e) {}
      // --file may point at any page, not just the app.
      if (typeof applyTheme === 'function') applyTheme(${JSON.stringify(theme)});
      ${evalJs}
      document.querySelectorAll('.toast').forEach(function (t) { t.remove(); });
      return 'ok';
    })()`;
  const res = await cdp.send('Runtime.evaluate', { expression: boot, returnByValue: true, awaitPromise: true });
  if (res.exceptionDetails) throw new Error('boot script failed: ' + JSON.stringify(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text));

  await sleep(400);

  // An explicit clip plus captureBeyondViewport makes Chrome render the whole
  // requested area rather than whatever the compositor surface happens to be.
  const metrics = await cdp.send('Page.getLayoutMetrics');
  const shot = await cdp.send('Page.captureScreenshot', {
    format: 'png',
    // captureBeyondViewport resizes the viewport to render, which fires a
    // resize event — and the app closes popup menus on resize. Only use it
    // when we genuinely need the whole page.
    captureBeyondViewport: fullPage,
    clip: {
      x: 0, y: 0,
      width,
      height: fullPage ? Math.ceil(metrics.contentSize.height) : height,
      scale: 1,
    },
  });

  const out = join(HERE, 'shots', name + '.png');
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, Buffer.from(shot.data, 'base64'));
  console.log(`wrote ${out}  (${width}x${height})`);

  cdp.ws.close();
} finally {
  chrome.kill();
}
