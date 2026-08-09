/* Timing check against a deliberately large roster: 2000 people, 8 lists.
   node test/perf.mjs                                                        */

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

const PORT = 9600 + Math.floor(Math.random() * 200);
const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${join(tmpdir(), 'ulm-perf-' + PORT)}`,
  'about:blank',
], { stdio: 'ignore' });

const sleep = ms => new Promise(r => setTimeout(r, ms));

const PROBE = `
  const t = (fn) => { const a = performance.now(); fn(); return Math.round(performance.now() - a); };

  State = blankState();
  State.fields = [
    { key: 'name', label: 'Name', type: 'text' }, { key: 'dept', label: 'Department', type: 'text' },
    { key: 'role', label: 'Role', type: 'text' }, { key: 'region', label: 'Region', type: 'text' },
    { key: 'avail', label: 'Availability', type: 'text' }, { key: 'years', label: 'Years', type: 'number' },
  ];
  State.nameField = 'name'; State.subField = 'dept'; State.tagFields = ['role', 'avail'];

  const depts = ['Operations','Outreach','Facilities','Hospitality','Media','Finance','Training'];
  const roles = ['Lead','Assistant','Volunteer','Coordinator'];
  const regs  = ['North','South','East','West'];
  const avs   = ['Weekdays','Weekends','Evenings','Anytime'];

  State.people = Array.from({ length: 2000 }, (_, i) => ({
    id: 'p' + i, pos: i, list: null, note: '',
    data: { name: 'Person Number ' + i, dept: depts[i % 7], role: roles[i % 4],
            region: regs[i % 4], avail: avs[i % 4], years: String(i % 25) },
  }));
  State.lists = Array.from({ length: 8 }, (_, i) => ({
    id: 'L' + i, name: 'Team ' + (i + 1), color: i % 8, capacity: null, note: '', collapsed: false,
  }));
  for (let i = 0; i < 1200; i++) State.people[i].list = 'L' + (i % 8);

  const first_render_ms = t(() => render());
  const search_ms = t(() => { Filters.q = 'operations'; render(); });
  Filters.q = '';
  const filter_ms = t(() => { Filters.fields.dept = { values: ['Media', 'Finance'] }; render(); });
  clearFilters();
  const filter_panel_ms = t(() => { document.querySelector('#filterPanel').hidden = false; renderFilterPanel(); });
  const move_50_ms = t(() => moveMany(State.people.slice(0, 50).map(p => p.id), 'L3'));
  const people_table_ms = t(() => { currentView = 'people'; render(); });
  currentView = 'board';
  render();

  let json;
  const serialize_ms = t(() => { json = JSON.stringify(State); });
  let blob;
  const xlsx_export_ms = t(() => { blob = toXlsx([{ name: 'Assignments', rows: assignmentRows() }]); });

  return JSON.stringify({
    cards_rendered_on_board: document.querySelectorAll('.board .card').length,
    first_render_ms, search_ms, filter_ms, filter_panel_ms, move_50_ms,
    people_table_ms, serialize_ms, xlsx_export_ms,
    workspace_kb: Math.round(json.length / 1024),
    xlsx_kb: Math.round(blob.size / 1024),
  }, null, 2);
`;

try {
  let wsUrl;
  for (let i = 0; i < 120; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const p = list.find(t => t.type === 'page' && t.webSocketDebuggerUrl);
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
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: pathToFileURL(APP).href });

  for (let i = 0; i < 100; i++) {
    const r = await send('Runtime.evaluate', { expression: `document.readyState === 'complete' && !!window.State`, returnByValue: true });
    if (r.result.value) break;
    await sleep(100);
  }
  await sleep(300);

  const r = await send('Runtime.evaluate', { expression: `(() => { ${PROBE} })()`, returnByValue: true });
  if (r.exceptionDetails) console.error('probe failed:', r.exceptionDetails.exception?.description);
  else console.log(r.result.value);

  sock.close();
} finally {
  chrome.kill();
}
