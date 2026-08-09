/* End-to-end checks against the real built single-file app, driven over the
   Chrome DevTools Protocol. Exercises the paths the unit tests can't reach:
   rendering, the import wizard, filters, the drawer, and the save/reload
   cycle — and fails on any console error or uncaught exception along the way.

   node test/integration.mjs                                                  */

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

if (!CHROME) { console.error('Need Chrome or Edge.'); process.exit(1); }
if (!existsSync(APP)) { console.error('Run build.ps1 first.'); process.exit(1); }

const PORT = 9800 + Math.floor(Math.random() * 150);
const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run', '--disable-extensions',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${join(tmpdir(), 'ulm-it-' + PORT)}`,
  'about:blank',
], { stdio: 'ignore' });

const sleep = ms => new Promise(r => setTimeout(r, ms));
const pageErrors = [];
const results = [];
let failures = 0;

function record(name, err) {
  if (err) { failures++; results.push(`FAIL  ${name}\n        ${err}`); }
  else results.push(`PASS  ${name}`);
}

async function findTarget() {
  for (let i = 0; i < 120; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const p = list.find(t => t.type === 'page' && t.webSocketDebuggerUrl);
      if (p) return p.webSocketDebuggerUrl;
    } catch {}
    await sleep(100);
  }
  throw new Error('Chrome never came up.');
}

let nextId = 1;
function connect(url) {
  const ws = new WebSocket(url);
  const pending = new Map();
  ws.addEventListener('message', ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const { resolve, reject } = pending.get(m.id);
      pending.delete(m.id);
      m.error ? reject(new Error(m.error.message)) : resolve(m.result);
    } else if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params.exceptionDetails;
      pageErrors.push(d.exception?.description || d.text);
    } else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
      pageErrors.push(m.params.args.map(a => a.description ?? a.value).join(' '));
    }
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
  return { ws, send, ready };
}

let cdp;

/** Evaluate an expression in the page and return its value, surfacing throws. */
async function run(expression) {
  const r = await cdp.send('Runtime.evaluate', {
    expression: `(async () => { ${expression} })()`,
    returnByValue: true, awaitPromise: true,
  });
  if (r.exceptionDetails) {
    throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  }
  return r.result.value;
}

/* ---------- real input ----------
   element.click() dispatches only a click event. Anything that depends on
   mousedown ordering — popup dismissal, drag starts — is invisible to it, so
   these drive the browser's real input pipeline instead. */

async function realClick(x, y) {
  for (const type of ['mousePressed', 'mouseReleased']) {
    await cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
  }
  await sleep(130);
}

/** Centre point of the first element matching an expression, or null. */
function boxOf(expression) {
  return run(`
    const n = ${expression};
    if (!n) return null;
    const r = n.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), text: n.textContent.trim() };
  `);
}

/** Find a menu item by text and really click it. Returns false if absent. */
async function clickMenuItem(pattern) {
  const box = await boxOf(`Array.from(document.querySelectorAll('.menu button')).find(b => ${pattern}.test(b.textContent))`);
  if (!box) return false;
  await realClick(box.x, box.y);
  return true;
}

const menuItems = () => run(`return Array.from(document.querySelectorAll('.menu button')).map(b => b.textContent.trim());`);

/** A step written in Node so it can interleave evaluation with real clicks. */
async function stepJs(name, fn) {
  try {
    record(name, (await fn()) || null);
  } catch (e) {
    record(name, e.message);
  }
  await resetChrome();
}

async function resetChrome() {
  try {
    await run(`
      while (openModals.length) openModals[openModals.length - 1].close();
      closeMenu();
      const d = document.querySelector('#drawer');
      if (d && !d.hidden) closeDrawer();
      document.querySelectorAll('.toast').forEach(t => t.remove());
      dragPayload = null;
      dragListId = null;
      // Always leave the app on the board. A step that bails out while in the
      // People tab would otherwise make every later board test fail looking
      // for columns that aren't rendered.
      if (currentView !== 'board') { currentView = 'board'; syncTabs(); render(); }
    `);
  } catch { /* the page itself is broken; the failure already says so */ }
}

/** A test step: `expression` must return null/undefined on success, or a message on failure. */
async function step(name, expression) {
  try {
    const problem = await run(expression);
    record(name, problem || null);
  } catch (e) {
    record(name, e.message);
  }
  // A step that bails early can leave a modal, menu or drawer open, which would
  // make every later step fail for the wrong reason. Reset the chrome between
  // steps so each failure is diagnosed on its own merits.
  await resetChrome();
}

async function reload() {
  await cdp.send('Page.reload');
  for (let i = 0; i < 100; i++) {
    try {
      const ok = await run(`return document.readyState === 'complete' && !!window.State;`);
      if (ok) break;
    } catch {}
    await sleep(100);
  }
  await sleep(250);
}

try {
  cdp = connect(await findTarget());
  await cdp.ready;
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  // A fixed viewport keeps the real-mouse coordinates meaningful.
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp.send('Page.navigate', { url: pathToFileURL(APP).href });

  for (let i = 0; i < 100; i++) {
    const ready = await cdp.send('Runtime.evaluate', {
      expression: `document.readyState === 'complete' && !!document.querySelector('#view')`,
      returnByValue: true,
    });
    if (ready.result.value) break;
    await sleep(100);
  }
  await sleep(300);

  /* ---------- boot ---------- */

  await step('empty workspace shows the getting-started screen', `
    try { localStorage.clear(); } catch (e) {}
    State = blankState(); render();
    const h = document.querySelector('.empty h2');
    if (!h) return 'no empty state rendered';
    if (!/adding people/i.test(h.textContent)) return 'unexpected heading: ' + h.textContent;
    if (document.querySelectorAll('.empty .row button').length !== 3) return 'expected 3 call-to-action buttons';
  `);

  /* ---------- board rendering ---------- */

  await step('sample data renders unassigned + one column per list', `
    loadSampleData();
    const cols = document.querySelectorAll('.board .column');
    if (cols.length !== 1 + State.lists.length) return 'got ' + cols.length + ' columns';
    if (!cols[0].classList.contains('is-unassigned')) return 'first column is not Unassigned';
    if (!document.querySelector('.add-column')) return 'missing add-list button';
    const count = cols[0].querySelector('.col-count').textContent;
    if (count !== String(State.people.length)) return 'unassigned count reads ' + count;
  `);

  await step('column footers offer only the action that suits them', `
    loadSampleData();
    const footText = sel => {
      const f = document.querySelector('.column[data-list="' + sel + '"] .col-foot');
      return f ? f.textContent.trim() : null;
    };

    const listFoot = footText(State.lists[0].id);
    if (listFoot === null) return 'a list has no footer';
    if (/Add to this list|Add person/i.test(listFoot)) return 'a list still offers to create a person: "' + listFoot + '"';
    if (!/Auto-fill/.test(listFoot)) return 'a list lost its auto-fill button: "' + listFoot + '"';

    const unassignedFoot = footText('');
    if (!/Add person/.test(unassignedFoot)) return 'Unassigned lost its add button: "' + unassignedFoot + '"';
    if (/Auto-fill/.test(unassignedFoot)) return 'Unassigned should not offer auto-fill';

    // Creating people is still reachable from the toolbar on either tab.
    if (!document.querySelector('#btnAddPerson')) return 'the toolbar add-person button is gone';
  `);

  await step('cards show title, subtitle and chips', `
    const card = document.querySelector('.board .card');
    if (!card.querySelector('.card-name').textContent.trim()) return 'card has no name';
    if (!card.querySelector('.card-sub')) return 'card has no subtitle';
    if (card.querySelectorAll('.card-meta .tag').length !== State.tagFields.length) return 'wrong chip count';
  `);

  await step('moving people updates both column counts', `
    const L = State.lists[0].id;
    const ids = State.people.slice(0, 5).map(p => p.id);
    moveMany(ids, L);
    const cols = document.querySelectorAll('.board .column');
    if (cols[0].querySelector('.col-count').textContent !== String(State.people.length - 5)) return 'unassigned count did not drop';
    const target = document.querySelector('.column[data-list="' + L + '"] .col-count');
    if (!/^5/.test(target.textContent)) return 'target column reads ' + target.textContent;
    if (document.querySelectorAll('.column[data-list="' + L + '"] .card').length !== 5) return 'wrong number of cards rendered';
  `);

  await step('capacity badge flags an over-full list', `
    const l = State.lists[0];
    commit(() => { getList(l.id).capacity = 2; });
    const badge = document.querySelector('.column[data-list="' + l.id + '"] .col-count');
    if (!badge.classList.contains('is-over')) return 'over-capacity not flagged (' + badge.textContent + ')';
    commit(() => { getList(l.id).capacity = null; });
  `);

  /* ---------- import wizard, end to end ---------- */

  await step('import wizard reads a real .xlsx and creates people + fields', `
    State = blankState(); render();
    const rows = [
      ['Full Name', 'Department', 'Shift', 'Years'],
      ['Ada Lovelace', 'Engineering', 'Weekends', '36'],
      ['Grace Hopper', 'Operations', 'Evenings', '45'],
      ['Kathleen Booth', 'Engineering', 'Weekends', '12'],
      ['Mary Jackson', 'Outreach', 'Weekdays', '20'],
    ];
    const blob = toXlsx([{ name: 'Roster', rows }]);
    const file = new File([blob], 'roster.xlsx');

    openImportWizard();
    await loadFile(file);
    if (!W || !W.sheets) return 'wizard never received the sheet';
    if (W.sheets[0].rows.length !== 5) return 'read ' + W.sheets[0].rows.length + ' rows';

    W.headerRow = 0;
    stepMapping();
    if (W.mapping.length !== 4) return 'mapped ' + W.mapping.length + ' columns';
    if (W.nameCol !== 0) return 'name column guessed as ' + W.nameCol;

    runImport();
    if (State.people.length !== 4) return 'imported ' + State.people.length + ' people';
    if (State.fields.length !== 4) return 'created ' + State.fields.length + ' fields';
    if (fieldLabel(State.nameField) !== 'Full Name') return 'name field is ' + fieldLabel(State.nameField);
    if (getField('years').type !== 'number') return 'Years should be inferred numeric, got ' + getField('years').type;
    if (personName(State.people[0]) !== 'Ada Lovelace') return 'first person is ' + personName(State.people[0]);
    wizardModal.close();
  `);

  await step('re-importing the same file can skip duplicates', `
    const rows = [
      ['Full Name', 'Department', 'Shift', 'Years'],
      ['Ada Lovelace', 'Engineering', 'Weekends', '36'],
      ['Alan Turing', 'Engineering', 'Weekdays', '30'],
    ];
    const file = new File([toXlsx([{ name: 'Roster', rows }])], 'again.xlsx');
    openImportWizard();
    await loadFile(file);
    W.headerRow = 0;
    stepMapping();
    W.dedupeKey = '0';           // match on Full Name
    W.dedupeMode = 'skip';
    runImport();
    wizardModal.close();
    if (State.people.length !== 5) return 'expected 5 people (4 + 1 new), got ' + State.people.length;
    const adas = State.people.filter(p => personName(p) === 'Ada Lovelace').length;
    if (adas !== 1) return 'Ada was duplicated ' + adas + ' times';
  `);

  await step('the wizard shows working buttons at every step (UI-driven)', `
    // Everything below goes through the actual buttons a user clicks, rather
    // than calling stepMapping()/runImport() directly — which is how a wizard
    // with no visible footer at all slipped past the earlier tests.
    State = blankState(); render();
    openImportWizard();

    const foot = () => document.querySelector('.modal-foot');
    const footButtons = () => Array.from(document.querySelectorAll('.modal-foot button')).map(b => b.textContent.trim());
    const clickFoot = re => {
      const b = Array.from(document.querySelectorAll('.modal-foot button')).find(x => re.test(x.textContent));
      if (!b) return false;
      b.click();
      return true;
    };

    if (!foot()) return 'step 1 has no footer in the document at all';
    if (!footButtons().length) return 'step 1 footer is empty';
    if (!footButtons().some(t => /Use pasted text/.test(t))) return 'step 1 buttons: ' + footButtons().join(' | ');

    // Paste a tab-separated table, exactly as Excel/Sheets puts on the clipboard.
    const ta = document.querySelector('.modal textarea');
    if (!ta) return 'no paste box on step 1';
    ta.value = 'First Name\\tLast Name\\tFellowship\\nAda\\tLovelace\\t3\\nGrace\\tHopper\\t1\\nAlan\\tTuring\\t2';
    ta.dispatchEvent(new Event('input', { bubbles: true }));

    if (!clickFoot(/Use pasted text/)) return 'no "Use pasted text" button to click';
    if (!/Check the columns/.test(document.querySelector('.modal-head h2').textContent)) return 'paste did not advance to step 2';
    if (!footButtons().some(t => /Next/.test(t))) return 'step 2 buttons: ' + footButtons().join(' | ');

    if (!clickFoot(/Next/)) return 'no Next button on step 2';
    if (!/Match columns/.test(document.querySelector('.modal-head h2').textContent)) return 'did not advance to step 3';
    if (!footButtons().some(t => /^Import /.test(t))) return 'step 3 buttons: ' + footButtons().join(' | ');

    if (!clickFoot(/^Import /)) return 'no Import button on step 3';
    if (!/Import complete/.test(document.querySelector('.modal-head h2').textContent)) return 'import did not finish';
    if (State.people.length !== 3) return 'imported ' + State.people.length + ' people';
    if (personName(State.people[0]) !== 'Ada Lovelace') return 'first person is ' + personName(State.people[0]);

    if (!clickFoot(/Done/)) return 'no Done button on the summary';
    if (document.querySelector('.modal')) return 'Done did not close the wizard';
  `);

  await step('a pasted table with no header row still imports', `
    State = blankState(); render();
    openImportWizard();
    const ta = document.querySelector('.modal textarea');
    ta.value = 'Ada\\tLovelace\\nGrace\\tHopper';
    Array.from(document.querySelectorAll('.modal-foot button')).find(b => /Use pasted text/.test(b.textContent)).click();

    // Tell it row 1 is data, not headers.
    const headerSelect = Array.from(document.querySelectorAll('.modal select'))
      .find(s => Array.from(s.options).some(o => /No header row/.test(o.text)));
    if (!headerSelect) return 'no "no header row" option offered';
    headerSelect.value = '-1';
    headerSelect.dispatchEvent(new Event('change'));

    Array.from(document.querySelectorAll('.modal-foot button')).find(b => /Next/.test(b.textContent)).click();
    Array.from(document.querySelectorAll('.modal-foot button')).find(b => /^Import /.test(b.textContent)).click();
    if (State.people.length !== 2) return 'imported ' + State.people.length + ' of 2';
    openModals[openModals.length - 1].close();
  `);

  await step('pasting nothing explains itself instead of advancing', `
    State = blankState(); render();
    openImportWizard();
    Array.from(document.querySelectorAll('.modal-foot button')).find(b => /Use pasted text/.test(b.textContent)).click();
    if (!/Import people/.test(document.querySelector('.modal-head h2').textContent)) return 'advanced on empty input';
    if (!document.querySelector('.toast')) return 'no explanation shown for an empty paste';
    openModals[openModals.length - 1].close();
    document.querySelectorAll('.toast').forEach(t => t.remove());
  `);

  await step('pasted TSV imports too', `
    State = blankState(); render();
    openImportWizard();
    W.sheets = [{ name: 'Pasted', rows: parseDelimited('Name\\tTeam\\nJo Chen\\tRed\\nSam Ali\\tBlue') }];
    W.headerRow = 0;
    stepMapping();
    runImport();
    wizardModal.close();
    if (State.people.length !== 2) return 'got ' + State.people.length + ' people';
    if (personName(State.people[1]) !== 'Sam Ali') return 'second person is ' + personName(State.people[1]);
  `);

  /* ---------- split First / Last name columns ---------- */

  await step('a First/Last roster is joined into one card title', `
    State = blankState(); render();
    const rows = [
      ['First Name', 'Last Name', 'Class', 'Gender'],
      // Invented, but shaped like the awkward cases: a hyphenated first name,
      // a shared surname, an accent, and a hyphenated surname.
      ['Jean-Baptiste', 'Okonkwo', 'S55', 'M'],
      ['Amara', 'Okonkwo', 'S55', 'F'],
      ['Zoë', 'Adeyemi-Clarke', 'W56', 'M'],
    ];
    openImportWizard();
    await loadFile(new File([toXlsx([{ name: 'Roster', rows }])], 'wc.xlsx'));
    W.headerRow = 0;
    stepMapping();
    if (W.nameCol !== 0) return 'first-name column detected as ' + W.nameCol;
    if (W.nameCol2 !== 1) return 'last-name column detected as ' + W.nameCol2;
    runImport();
    wizardModal.close();

    if (personName(State.people[0]) !== 'Jean-Baptiste Okonkwo') return 'card title is ' + personName(State.people[0]);
    if (personName(State.people[2]) !== 'Zoë Adeyemi-Clarke') return 'accented name became ' + personName(State.people[2]);
    if (fieldLabel(State.nameField) !== 'Name') return 'name field is labelled ' + fieldLabel(State.nameField);
    // The originals must survive so you can still sort/filter by surname.
    if (!State.fields.some(f => f.label === 'Last Name')) return 'Last Name column was dropped';
    if (personValue(State.people[0], State.subField) === 'Jean-Baptiste') return 'subtitle just repeats the first name';
  `);

  await step('boolean-looking columns are not auto-chosen as chips', `
    State = blankState(); render();
    const rows = [
      ['First Name', 'Last Name', 'Fellowship', 'Parent'],
      ['A', 'One', '1', 'FALSE'],
      ['B', 'Two', '2', 'TRUE'],
      ['C', 'Three', '3', 'FALSE'],
    ];
    openImportWizard();
    await loadFile(new File([toXlsx([{ name: 'R', rows }])], 'b.xlsx'));
    W.headerRow = 0; stepMapping(); runImport(); wizardModal.close();
    const parent = State.fields.find(f => f.label === 'Parent').key;
    if (State.tagFields.includes(parent)) return 'TRUE/FALSE column became a chip';
    if (State.subField === parent) return 'TRUE/FALSE column became the subtitle';
  `);

  /* ---------- auto-fill ---------- */

  await step('auto-fill respects the active filters', `
    loadSampleData();
    clearFilters();
    Filters.fields.dept = { values: ['Media'] };
    render();
    const list = State.lists[2];
    const wanted = State.people.filter(p => !p.list && matchesPerson(p));
    if (wanted.length < 2) return 'not enough sample people to test with';

    autoFillList(list);
    const go = Array.from(document.querySelectorAll('.modal-foot button')).find(b => /^Add /.test(b.textContent));
    if (!go) return 'no Add button; foot read: ' + document.querySelector('.modal-foot').textContent;
    go.click();

    const got = membersOf(list.id);
    if (got.length !== wanted.length) return 'added ' + got.length + ' of ' + wanted.length;
    if (!got.every(p => matchesPerson(p))) return 'pulled in somebody who did not match the filter';
    clearFilters(); render();
  `);

  await step('auto-fill stops at capacity and leaves the rest alone', `
    loadSampleData();
    clearFilters();
    const list = State.lists[0];
    commit(() => { getList(list.id).capacity = 4; });
    const before = State.people.filter(p => !p.list).length;

    autoFillList(getList(list.id));
    // 'Fill up to capacity' is the default when a capacity is set.
    Array.from(document.querySelectorAll('.modal-foot button')).find(b => /^Add /.test(b.textContent)).click();

    if (membersOf(list.id).length !== 4) return 'list holds ' + membersOf(list.id).length + ', expected 4';
    if (State.people.filter(p => !p.list).length !== before - 4) return 'wrong number left unassigned';
  `);

  await step('auto-fill can shuffle, and undo puts everyone back', `
    loadSampleData();
    clearFilters();
    const list = State.lists[1];
    const beforeUnassigned = State.people.filter(p => !p.list).length;

    autoFillList(list);
    const pick = label => {
      const r = Array.from(document.querySelectorAll('.modal input[type=radio]'))
        .find(x => x.parentElement.textContent.includes(label));
      if (!r) return false;
      r.checked = true; r.dispatchEvent(new Event('change'));
      return true;
    };
    // This list has a capacity, so override the default cap before shuffling.
    if (!pick('All of them')) return 'no "All of them" option offered';
    if (!pick('Shuffle')) return 'no shuffle option offered';
    Array.from(document.querySelectorAll('.modal-foot button')).find(b => /^Add /.test(b.textContent)).click();

    if (membersOf(list.id).length !== beforeUnassigned) return 'shuffle did not take everyone';
    undo();
    if (State.people.filter(p => !p.list).length !== beforeUnassigned) return 'undo did not restore the unassigned pool';
  `);

  await step('auto-fill offers nothing when there is nobody to add', `
    loadSampleData();
    clearFilters();
    Filters.q = 'zzzz-nobody-matches-this';
    render();
    autoFillList(State.lists[0]);
    const btn = Array.from(document.querySelectorAll('.modal-foot button')).find(b => /Nobody to add/.test(b.textContent));
    if (!btn) return 'expected a disabled "Nobody to add" button';
    if (!btn.disabled) return 'button should be disabled';
    openModals[openModals.length - 1].close();
    clearFilters(); render();
  `);

  /* ---------- setting lists up in bulk ---------- */

  const setupRows = `Array.from(document.querySelectorAll('.setup-rows input[type=text]'))`;
  const setupCaps = `Array.from(document.querySelectorAll('.setup-rows input[type=number]'))`;
  const clickIn = (scope, re) => `Array.from(document.querySelectorAll('${scope}')).find(b => ${re}.test(b.textContent)).click();`;

  await step('an empty board opens the setup dialog rather than one prompt at a time', `
    State = blankState(); render();
    document.querySelector('#btnAddList').click();
    await new Promise(r => setTimeout(r, 60));
    const modal = document.querySelector('.modal');
    if (!modal) return 'nothing opened';
    if (!/Set up your lists/.test(modal.querySelector('h2').textContent)) return 'opened: ' + modal.querySelector('h2').textContent;
    if (!document.querySelector('.setup-rows')) return 'no rows to fill in';
    openModals[openModals.length - 1].close();

    // The board button should say the same thing.
    loadSampleData();
    State.lists = [];
    render();
    const addCol = document.querySelector('.add-column');
    if (!/Set up lists/.test(addCol.textContent)) return 'the board button reads "' + addCol.textContent.trim() + '"';
  `);

  await step('several lists with capacities are created in one go', `
    State = blankState(); render();
    try { localStorage.removeItem('ulm.listsets.v1'); } catch (e) {}
    openListSetup();

    ${setupRows}[0].value = 'Saturday team';
    ${setupRows}[0].dispatchEvent(new Event('input'));
    ${setupCaps}[0].value = '12';
    ${setupCaps}[0].dispatchEvent(new Event('input'));

    ${clickIn('.modal button', '/Add another/')}
    ${setupRows}[1].value = 'Sunday team';
    ${setupRows}[1].dispatchEvent(new Event('input'));
    ${setupCaps}[1].value = '8';
    ${setupCaps}[1].dispatchEvent(new Event('input'));

    const create = Array.from(document.querySelectorAll('.modal-foot button')).find(b => /^Create /.test(b.textContent));
    if (!create) return 'no create button';
    if (!/2 lists/.test(create.textContent)) return 'button reads "' + create.textContent + '"';
    create.click();
    await new Promise(r => setTimeout(r, 60));

    if (State.lists.length !== 2) return 'created ' + State.lists.length + ' lists';
    if (State.lists[0].name !== 'Saturday team') return 'first is "' + State.lists[0].name + '"';
    if (State.lists[0].capacity !== 12) return 'first capacity is ' + State.lists[0].capacity;
    if (State.lists[1].capacity !== 8) return 'second capacity is ' + State.lists[1].capacity;
    if (State.lists[0].color === State.lists[1].color) return 'both lists got the same colour';
    if (document.querySelector('.modal')) return 'the dialog stayed open';
  `);

  await step('a column of the roster can become the lists', `
    loadSampleData();
    commit(() => { State.lists = []; });
    openListSetup();

    const suggestion = Array.from(document.querySelectorAll('.setup-chips button'))
      .find(b => /One list per Department/.test(b.textContent));
    if (!suggestion) return 'no suggestion from the roster; chips: '
      + Array.from(document.querySelectorAll('.setup-chips button')).map(b => b.textContent.trim()).join(' | ');
    suggestion.click();

    const names = ${setupRows}.map(i => i.value).filter(Boolean);
    const depts = distinctValues('dept').filter(v => v.value !== BLANK).map(v => v.value);
    if (names.length !== depts.length) return 'filled ' + names.length + ' rows for ' + depts.length + ' departments';
    for (const d of depts) if (!names.includes(d)) return 'missing a row for ' + d;

    ${clickIn('.modal-foot button', '/^Create /')}
    await new Promise(r => setTimeout(r, 60));
    if (State.lists.length !== depts.length) return 'created ' + State.lists.length + ' lists';
  `);

  await step('a set of lists can be saved and reused', `
    State = blankState(); render();
    try { localStorage.removeItem('ulm.listsets.v1'); } catch (e) {}
    openListSetup();

    ${setupRows}[0].value = 'Alpha';
    ${setupRows}[0].dispatchEvent(new Event('input'));
    ${clickIn('.modal button', '/Add another/')}
    ${setupRows}[1].value = 'Beta';
    ${setupRows}[1].dispatchEvent(new Event('input'));

    // Tick "save these as a set" and name it.
    const tick = Array.from(document.querySelectorAll('.modal input[type=checkbox]'))[0];
    if (!tick) return 'no option to save the set';
    tick.checked = true;
    tick.dispatchEvent(new Event('change'));
    const nameBox = Array.from(document.querySelectorAll('.modal input[type=text]')).pop();
    nameBox.value = 'Weekend crews';
    nameBox.dispatchEvent(new Event('input'));

    ${clickIn('.modal-foot button', '/^Create /')}
    await new Promise(r => setTimeout(r, 60));
    if (loadListSets().length !== 1) return 'the set was not remembered';

    // Reopen on a clean board: the set should be offered and fill the rows.
    State = blankState(); render();
    openListSetup();
    const chip = Array.from(document.querySelectorAll('.setup-chips button')).find(b => /Weekend crews/.test(b.textContent));
    if (!chip) return 'the saved set was not offered';
    chip.click();
    const names = ${setupRows}.map(i => i.value).filter(Boolean);
    if (names.join() !== 'Alpha,Beta') return 'the set filled in "' + names.join() + '"';
    openModals[openModals.length - 1].close();
  `);

  await step('once lists exist, adding one more is still a single prompt', `
    loadSampleData();
    document.querySelector('#btnAddList').click();
    await new Promise(r => setTimeout(r, 60));
    const h = document.querySelector('.modal h2').textContent;
    if (!/New list/.test(h)) return 'opened "' + h + '" instead of the quick prompt';
    openModals[openModals.length - 1].close();
  `);

  /* ---------- filling every list at once ---------- */

  await step('Fill places people into every list up to its capacity', `
    loadSampleData();
    clearFilters();
    const [a, b, c] = State.lists;                 // capacities 12, 12, none
    document.querySelector('#btnFillAll').click();
    await new Promise(r => setTimeout(r, 60));
    const modal = document.querySelector('.modal');
    if (!modal) return 'the Fill dialog did not open';
    if (!document.querySelector('.fill-rows')) return 'no per-list breakdown';

    const go = Array.from(document.querySelectorAll('.modal-foot button')).find(x => /^Place /.test(x.textContent));
    if (!go) return 'no place button; foot: ' + document.querySelector('.modal-foot').textContent;
    if (!/24 people/.test(go.textContent)) return 'button reads "' + go.textContent + '" (expected 24)';
    go.click();
    await new Promise(r => setTimeout(r, 60));

    if (membersOf(a.id).length !== 12) return a.name + ' has ' + membersOf(a.id).length;
    if (membersOf(b.id).length !== 12) return b.name + ' has ' + membersOf(b.id).length;
    if (membersOf(c.id).length !== 0) return 'the list with no capacity took ' + membersOf(c.id).length;
    if (membersOf(null).length !== 24) return membersOf(null).length + ' left unassigned, expected 24';

    undo();
    if (stats().assigned !== 0) return 'undo did not clear the whole fill';
  `);

  await step('leftovers can be sent to a chosen list', `
    loadSampleData();
    clearFilters();
    const [a, b, c] = State.lists;
    openFillAll();
    const select = document.querySelector('.modal select');
    if (!select) return 'no leftovers option';
    const opt = Array.from(select.options).find(o => o.textContent.includes(c.name));
    if (!opt) return 'the third list is not offered for leftovers';
    select.value = opt.value;
    select.dispatchEvent(new Event('change'));

    ${clickIn('.modal-foot button', '/^Place /')}
    await new Promise(r => setTimeout(r, 60));

    if (membersOf(null).length !== 0) return membersOf(null).length + ' people were left unassigned';
    if (membersOf(c.id).length !== 24) return c.name + ' took ' + membersOf(c.id).length + ' of 24';
    if (membersOf(a.id).length !== 12) return a.name + ' has ' + membersOf(a.id).length;
  `);

  await step('a capacity typed into the Fill dialog sticks', `
    loadSampleData();
    clearFilters();
    const target = State.lists[2];                 // starts with no capacity
    if (target.capacity) return 'this list already had a capacity';
    openFillAll();

    const caps = Array.from(document.querySelectorAll('.fill-rows input[type=number]'));
    if (caps.length !== State.lists.length) return 'expected one capacity box per list';
    caps[2].value = '5';
    caps[2].dispatchEvent(new Event('input'));
    await new Promise(r => setTimeout(r, 30));

    ${clickIn('.modal-foot button', '/^Place /')}
    await new Promise(r => setTimeout(r, 60));

    if (getList(target.id).capacity !== 5) return 'capacity saved as ' + getList(target.id).capacity;
    if (membersOf(target.id).length !== 5) return target.name + ' took ' + membersOf(target.id).length + ' of 5';
  `);

  await step('Fill only ever touches people the filters allow', `
    loadSampleData();
    clearFilters();
    Filters.fields.dept = { values: ['Media'] };
    render();
    const media = State.people.filter(matchesPerson).length;
    if (media < 2) return 'not enough people to test with';

    openFillAll();
    ${clickIn('.modal-foot button', '/^Place /')}
    await new Promise(r => setTimeout(r, 60));

    const placed = State.people.filter(p => p.list);
    if (!placed.length) return 'nobody was placed';
    for (const p of placed) {
      if (!matchesPerson(p)) return 'placed ' + personName(p) + ', who the filters exclude';
    }
    if (placed.length > media) return 'placed more people than matched';
    clearFilters(); render();
  `);

  await step('Fill offers to set lists up when there are none', `
    loadSampleData();
    commit(() => { State.lists = []; });
    openFillAll();
    await new Promise(r => setTimeout(r, 60));
    const h = document.querySelector('.modal h2');
    if (!h || !/Set up your lists/.test(h.textContent)) return 'did not redirect to list setup';
    openModals[openModals.length - 1].close();
  `);

  /* ---------- filters ---------- */

  await step('filter panel builds a control per populated field', `
    loadSampleData();
    document.querySelector('#btnFilter').click();
    const groups = document.querySelectorAll('#filterPanel .filter-group');
    if (groups.length < 2) return 'only ' + groups.length + ' filter groups';
    const labels = Array.from(groups).map(g => g.querySelector('label span').textContent);
    if (labels[0] !== 'Assignment') return 'first group is ' + labels[0];
    if (!labels.includes('Department')) return 'no Department filter; got ' + labels.join(', ');
  `);

  await step('filtered-out people are removed from the board, not greyed out', `
    loadSampleData();
    clearFilters();
    Filters.fields.dept = { values: ['Operations'] };
    render();

    const cards = Array.from(document.querySelectorAll('.board .card'));
    const expected = State.people.filter(matchesPerson).length;
    if (!expected) return 'the filter matched nobody, so this proves nothing';
    if (cards.length !== expected) return 'drew ' + cards.length + ' cards for ' + expected + ' matching people';

    // Nothing may be left on screen in a faded state.
    if (document.querySelectorAll('.board .card.is-dim').length) return 'some cards are still dimmed';
    for (const c of cards) {
      if (parseFloat(getComputedStyle(c).opacity) < 0.95) return 'a card is rendered faded';
      const id = c.dataset.person;
      if (!matchesPerson(getPerson(id))) return 'a non-matching person is still on the board';
    }

    const chip = document.querySelector('#filterChips .chip');
    if (!chip) return 'no filter chip shown';
    if (!/Department/.test(chip.textContent)) return 'chip reads ' + chip.textContent;
    if (document.querySelector('#filterCount').textContent !== '1') return 'filter badge wrong';
  `);

  await step('column counts still reveal how many are hidden', `
    // With people hidden, the count is the only clue the rest exist.
    const col = document.querySelector('.column[data-list=""]');
    const all = membersOf(null);
    const matching = all.filter(matchesPerson).length;
    if (matching === all.length) return 'Unassigned is not actually filtered, so the check is void';
    const text = col.querySelector('.col-count').textContent;
    if (text !== matching + ' of ' + all.length) return 'count reads "' + text + '"';
  `);

  await step('a capacity list shows what you are seeing, not just its capacity', `
    loadSampleData();
    clearFilters();
    const list = State.lists[0];                 // the sample data gives this one a capacity
    commit(() => { getList(list.id).capacity = 12; });
    moveMany(State.people.slice(0, 8).map(p => p.id), list.id);
    const badge = () => document.querySelector('.column[data-list="' + list.id + '"] .col-count');

    // Unfiltered, capacity is the useful number.
    if (badge().textContent !== '8/12') return 'unfiltered badge reads "' + badge().textContent + '"';

    Filters.fields.dept = { values: ['Media'] };
    render();
    const shown = membersOf(list.id).filter(matchesPerson).length;
    if (shown === 8) return 'the filter hid nobody, so this proves nothing';
    if (badge().textContent !== shown + ' of 8') return 'filtered badge reads "' + badge().textContent + '"';
    if (!/capacity 12/.test(badge().title)) return 'capacity vanished from the tooltip: ' + badge().title;
    if (document.querySelectorAll('.column[data-list="' + list.id + '"] .card').length !== shown) {
      return 'card count does not match the badge';
    }
    clearFilters(); render();
  `);

  await step('a fully filtered column says so instead of looking empty', `
    clearFilters();
    Filters.q = 'zzzz-nobody';
    render();
    if (document.querySelectorAll('.board .card').length !== 0) return 'cards survived a filter matching nobody';
    const note = document.querySelector('.board .col-empty');
    if (!note) return 'no explanation shown in the empty columns';
    if (!/match/i.test(note.textContent)) return 'unhelpful message: ' + note.textContent;
    clearFilters(); render();
  `);

  await step('search narrows the board and clearing restores everyone', `
    clearFilters(); render();
    const before = document.querySelectorAll('.board .card').length;
    Filters.q = 'facilities';
    render();
    const after = document.querySelectorAll('.board .card').length;
    if (after >= before) return 'search did not narrow anything';
    if (after === 0) return 'search matched nobody';
    clearFilters(); render();
    if (document.querySelectorAll('.board .card').length !== before) return 'clearing did not bring everyone back';
  `);

  /* ---------- drag & drop ---------- */

  /* dragPayload is what a card's dragstart sets, so seeding it stands in for a
     drag already under way; the dragover/drop handlers are the real ones. */

  await step('dropping onto an expanded list still works', `
    loadSampleData();
    clearFilters();
    const person = State.people[0].id;
    const list = State.lists[0].id;

    dragPayload = [person];
    const body = document.querySelector('.column[data-list="' + list + '"] .col-body');
    if (!body) return 'no drop body on the expanded column';
    const dt = new DataTransfer();
    body.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
    if (!document.querySelector('.column.is-dragover')) return 'no drop highlight while dragging over';
    body.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));

    if (getPerson(person).list !== list) return 'the person did not move';
    if (dragPayload !== null) return 'the drag was not cleared afterwards';
    if (document.querySelector('.column.is-dragover')) return 'the highlight was left behind';
  `);

  await step('a collapsed list accepts a dropped person', `
    loadSampleData();
    clearFilters();
    const list = State.lists[1];
    commit(() => { getList(list.id).collapsed = true; });

    const col = document.querySelector('.column[data-list="' + list.id + '"]');
    if (!col.classList.contains('is-collapsed')) return 'the column did not render collapsed';
    if (col.querySelector('.col-body')) return 'a collapsed column should have no card body';

    const person = State.people.find(p => p.list !== list.id).id;
    const before = membersOf(list.id).length;

    // Clear the sample-data toast so anything left is the drop's own message.
    document.querySelectorAll('.toast').forEach(t => t.remove());

    dragPayload = [person];
    const dt = new DataTransfer();
    col.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
    if (!col.classList.contains('is-dragover')) return 'no drop highlight on the collapsed column';

    col.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));

    if (getPerson(person).list !== list.id) return 'the person was not added to the collapsed list';
    if (membersOf(list.id).length !== before + 1) return 'list holds ' + membersOf(list.id).length + ', expected ' + (before + 1);
    if (dragPayload !== null) return 'the drag was not cleared';
    if (document.querySelector('.column.is-dragover')) return 'the highlight was left behind';

    // Asserted here rather than in a later step: the harness clears toasts
    // between steps, and the toast is the only feedback a collapsed drop gives.
    const toastEl = document.querySelector('.toast');
    if (!toastEl) return 'no confirmation that anything happened';
    if (!toastEl.textContent.includes(list.name)) return 'the message does not name the list: ' + toastEl.textContent;

    // It must stay collapsed, with its count updated in place.
    const after = document.querySelector('.column[data-list="' + list.id + '"]');
    if (!after.classList.contains('is-collapsed')) return 'the drop expanded the column';
    const badge = after.querySelector('.col-count');
    if (!badge || getComputedStyle(badge).display === 'none') return 'the count is not visible while collapsed';
    if (!badge.textContent.includes(String(membersOf(list.id).length))) {
      return 'count reads "' + badge.textContent + '" for ' + membersOf(list.id).length + ' people';
    }
  `);

  await step('dropping several selected people onto a collapsed list moves them all', `
    loadSampleData();
    clearFilters();
    const list = State.lists[2];
    commit(() => { getList(list.id).collapsed = true; });
    const ids = State.people.slice(0, 3).map(p => p.id);

    const col = document.querySelector('.column[data-list="' + list.id + '"]');
    dragPayload = ids.slice();
    const dt = new DataTransfer();
    col.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
    col.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));

    if (membersOf(list.id).length !== 3) return 'moved ' + membersOf(list.id).length + ' of 3';
    for (const id of ids) if (getPerson(id).list !== list.id) return 'one of the three was left behind';
    undo();
    if (membersOf(list.id).length !== 0) return 'undo did not put them back';
  `);

  await step('a collapsed column hugs its label instead of leaving empty space', `
    loadSampleData();
    // Give it enough people that an open column would be tall.
    moveMany(State.people.slice(0, 12).map(p => p.id), State.lists[0].id);
    commit(() => { getList(State.lists[0].id).collapsed = true; });

    const col = document.querySelector('.column[data-list="' + State.lists[0].id + '"]');
    const rect = col.getBoundingClientRect();
    if (rect.width > 60) return 'collapsed column is not narrow (' + Math.round(rect.width) + 'px)';

    // Tall enough to drop onto, but not a full-height empty panel.
    if (rect.height < 120) return 'too small to drag onto (' + Math.round(rect.height) + 'px)';
    const boardH = document.querySelector('.board').getBoundingClientRect().height;
    if (rect.height > boardH * 0.8) return 'still stretching down the board (' + Math.round(rect.height) + ' of ' + Math.round(boardH) + ')';

    // Nothing should sit below the header — that was the grey box.
    const head = col.querySelector('.col-head').getBoundingClientRect();
    const slack = rect.bottom - head.bottom;
    if (slack > 12) return Math.round(slack) + 'px of empty panel below the label';

    // The name still has to be readable down the strip.
    const label = col.querySelector('.col-title');
    if (label.textContent.trim() !== State.lists[0].name) return 'the label reads "' + label.textContent.trim() + '"';
    const lr = label.getBoundingClientRect();
    if (lr.height < 40) return 'the label collapsed to ' + Math.round(lr.height) + 'px tall';
    if (getComputedStyle(label).writingMode.indexOf('vertical') !== 0) return 'the label is not running vertically';

    // And it must still take a drop.
    const person = State.people.find(p => p.list !== State.lists[0].id).id;
    dragPayload = [person];
    const dt = new DataTransfer();
    col.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    if (getPerson(person).list !== State.lists[0].id) return 'it no longer accepts a drop';

    commit(() => { getList(State.lists[0].id).collapsed = false; });
  `);

  /* ---------- reordering lists ---------- */

  await step('a list can be dragged to a new position', `
    loadSampleData();
    clearFilters();
    const order = () => State.lists.map(l => l.name);
    const before = order();
    if (before.length < 3) return 'need at least three lists';

    // Drag the first list and drop it on the right-hand side of the last.
    const dragged = State.lists[0];
    const target = State.lists[2];
    const headEl = document.querySelector('.column[data-list="' + dragged.id + '"] .col-head');
    if (headEl.getAttribute('draggable') !== 'true') return 'list headers are not draggable';

    const dt = new DataTransfer();
    headEl.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
    if (dragListId !== dragged.id) return 'dragging the header did not pick up the list';

    const targetCol = document.querySelector('.column[data-list="' + target.id + '"]');
    const r = targetCol.getBoundingClientRect();
    const rightEdge = Math.round(r.left + r.width - 5);
    targetCol.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: rightEdge }));
    if (!targetCol.classList.contains('is-drop-after')) return 'no marker showing where it would land';
    targetCol.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: rightEdge }));

    const after = order();
    if (after[after.length - 1] !== before[0]) return 'order is now ' + after.join(' | ');
    if (after.length !== before.length) return 'a list was lost or duplicated';
    if (dragListId !== null) return 'the drag was not cleared';
    if (document.querySelector('.column.is-drop-after')) return 'the marker was left behind';

    undo();
    if (order().join() !== before.join()) return 'undo did not restore the order';
  `);

  await step('dropping on the left half puts the list before the target', `
    loadSampleData();
    const dragged = State.lists[2];
    const target = State.lists[0];
    const head = document.querySelector('.column[data-list="' + dragged.id + '"] .col-head');
    const dt = new DataTransfer();
    head.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));

    const col = document.querySelector('.column[data-list="' + target.id + '"]');
    const r = col.getBoundingClientRect();
    const leftEdge = Math.round(r.left + 5);
    col.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: leftEdge }));
    if (!col.classList.contains('is-drop-before')) return 'expected a before-marker';
    col.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: leftEdge }));

    if (State.lists[0].id !== dragged.id) return 'it did not become the first list';
  `);

  await step('dropping a list on itself changes nothing', `
    loadSampleData();
    const historyBefore = History.length;      // loadSampleData itself records one
    const order = State.lists.map(l => l.id).join();
    const list = State.lists[1];
    const head = document.querySelector('.column[data-list="' + list.id + '"] .col-head');
    const col = document.querySelector('.column[data-list="' + list.id + '"]');
    const dt = new DataTransfer();
    head.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
    const r = col.getBoundingClientRect();
    col.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: Math.round(r.left + 5) }));

    if (State.lists.map(l => l.id).join() !== order) return 'the order changed';
    if (History.length !== historyBefore) return 'a pointless undo step was recorded';
  `);

  await step('the Unassigned column cannot be dragged, but accepts a list before it', `
    loadSampleData();
    const un = document.querySelector('.column[data-list=""] .col-head');
    if (un.getAttribute('draggable') === 'true') return 'Unassigned is draggable';

    const last = State.lists[State.lists.length - 1];
    const head = document.querySelector('.column[data-list="' + last.id + '"] .col-head');
    const dt = new DataTransfer();
    head.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
    const col = document.querySelector('.column[data-list=""]');
    col.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: 20 }));
    if (State.lists[0].id !== last.id) return 'dropping on Unassigned did not make it first';
  `);

  await step('renaming a list is not hijacked by the drag handle', `
    loadSampleData();
    const list = State.lists[0];
    const input = document.querySelector('.column[data-list="' + list.id + '"] .col-title');
    if (input.getAttribute('draggable') !== 'false') return 'the name box would start a column drag';

    // A drag starting on the name box must not pick the column up.
    dragListId = null;
    const dt = new DataTransfer();
    input.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
    if (dragListId) return 'dragging the name box started a column drag';

    input.value = 'Renamed By Hand';
    input.dispatchEvent(new Event('change'));
    if (getList(list.id).name !== 'Renamed By Hand') return 'renaming stopped working';
  `);

  await step('dragging a person is unaffected by list dragging', `
    loadSampleData();
    clearFilters();
    dragListId = null;
    const person = State.people[0].id;
    const list = State.lists[1].id;
    dragPayload = [person];
    const body = document.querySelector('.column[data-list="' + list + '"] .col-body');
    const dt = new DataTransfer();
    body.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
    body.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    if (getPerson(person).list !== list) return 'the person no longer moves';
    if (State.lists[1].id !== list) return 'a list got reordered by a person drag';
  `);

  /* ---------- adding people from the table ---------- */

  await step('the People table ends with a row for adding someone', `
    loadSampleData();
    clearFilters();
    currentView = 'people'; syncTabs(); render();

    const addRow = document.querySelector('.ptable tr.add-row');
    if (!addRow) return 'no add row in the table';
    const rows = document.querySelectorAll('.ptable tbody tr');
    if (rows[rows.length - 1] !== addRow) return 'the add row is not last';

    // A box per column, lined up with the data above it.
    const boxes = addRow.querySelectorAll('input');
    if (boxes.length !== State.fields.length) {
      return 'has ' + boxes.length + ' boxes for ' + State.fields.length + ' fields';
    }
    if (!addRow.querySelector('.add-name')) return 'the name box is not marked';
    if (!addRow.querySelector('select.add-list')) return 'no way to choose a list';
    if (addRow.cells.length !== document.querySelector('.ptable thead tr').cells.length) {
      return 'the add row does not line up with the header';
    }
    for (const f of State.fields) {
      if (!Array.from(boxes).some(b => b.placeholder.includes(f.label))) {
        return 'no box labelled for "' + f.label + '"';
      }
    }
  `);

  await step('a person can be added with every column filled in at once', `
    loadSampleData();
    clearFilters();
    currentView = 'people'; syncTabs(); render();
    const before = State.people.length;

    const addRow = document.querySelector('.ptable tr.add-row');
    const value = { name: 'Fully Specified', dept: 'Facilities', role: 'Lead', avail: 'Weekends', region: 'North', years: '9' };
    for (const f of State.fields) {
      const box = Array.from(addRow.querySelectorAll('input')).find(b => b.placeholder.includes(f.label));
      if (!box) return 'no box for ' + f.label;
      box.value = value[f.key] ?? 'x';
    }
    // And drop them straight into a list while we are at it.
    const target = State.lists[1];
    const select = addRow.querySelector('select.add-list');
    select.value = target.id;
    select.dispatchEvent(new Event('change'));

    addRow.querySelector('.add-name').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await new Promise(r => setTimeout(r, 60));

    if (State.people.length !== before + 1) return 'nobody was added';
    const added = State.people[State.people.length - 1];
    for (const f of State.fields) {
      const want = value[f.key] ?? 'x';
      if (String(personValue(added, f.key)) !== want) {
        return f.label + ' saved as "' + personValue(added, f.key) + '" instead of "' + want + '"';
      }
    }
    if (added.list !== target.id) return 'the chosen list was ignored';

    // The list choice sticks for the next person; the text boxes do not.
    const nextRow = document.querySelector('.ptable tr.add-row');
    if (nextRow.querySelector('select.add-list').value !== target.id) return 'the list choice was forgotten';
    for (const b of nextRow.querySelectorAll('input')) {
      if (b.value !== '') return 'a box kept the value "' + b.value + '"';
    }

    // …but it must not survive that list being deleted.
    commit(() => { State.lists = State.lists.filter(l => l.id !== target.id); });
    currentView = 'people'; syncTabs(); render();
    if (addRowList) return 'still pointing at a list that no longer exists';
    const box = document.querySelector('.ptable tr.add-row .add-name');
    box.value = 'After Deletion';
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await new Promise(r => setTimeout(r, 60));
    const orphan = State.people[State.people.length - 1];
    if (orphan.list !== null) return 'the new person was put in a deleted list';
  `);

  await step('Escape clears the add row without adding anyone', `
    loadSampleData();
    currentView = 'people'; syncTabs(); render();
    const before = State.people.length;
    const addRow = document.querySelector('.ptable tr.add-row');
    addRow.querySelectorAll('input').forEach(b => { b.value = 'typed'; });
    addRow.querySelector('.add-name').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));

    if (State.people.length !== before) return 'Escape added somebody';
    for (const b of document.querySelectorAll('.ptable tr.add-row input')) {
      if (b.value !== '') return 'a box still reads "' + b.value + '"';
    }
  `);

  await step('other columns without a name add nobody', `
    loadSampleData();
    currentView = 'people'; syncTabs(); render();
    const before = State.people.length;
    const addRow = document.querySelector('.ptable tr.add-row');
    const dept = Array.from(addRow.querySelectorAll('input')).find(b => b.placeholder.includes('Department'));
    dept.value = 'Facilities';
    dept.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await new Promise(r => setTimeout(r, 60));

    if (State.people.length !== before) return 'created a person with no name';
    if (document.activeElement !== document.querySelector('.ptable tr.add-row .add-name')) {
      return 'focus was not sent to the name box';
    }
  `);

  await step('typing a name adds them, clears the box and keeps focus', `
    loadSampleData();
    clearFilters();
    addRowList = '';                 // this covers the plain name-only path
    currentView = 'people'; syncTabs(); render();

    const before = State.people.length;
    const box = () => document.querySelector('.ptable tr.add-row .add-name');
    const type = name => {
      const input = box();
      input.value = name;
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    };

    type('Brand New Person');
    await new Promise(r => setTimeout(r, 60));

    if (State.people.length !== before + 1) return 'added ' + (State.people.length - before) + ' people';
    const added = State.people[State.people.length - 1];
    if (personName(added) !== 'Brand New Person') return 'the person is called "' + personName(added) + '"';
    if (added.list !== null) return 'the new person was placed in a list';

    const names = Array.from(document.querySelectorAll('.ptable tbody tr .name-cell')).map(c => c.textContent);
    if (!names.includes('Brand New Person')) return 'the new person is not shown in the table';

    // Ready for the next name without touching the mouse.
    if (box().value !== '') return 'the box still reads "' + box().value + '"';
    if (document.activeElement !== box()) return 'focus moved away from the add box';

    type('Second Person');
    await new Promise(r => setTimeout(r, 60));
    if (!State.people.some(p => personName(p) === 'Second Person')) return 'the second name was not added';
    if (document.activeElement !== box()) return 'focus was lost on the second add';
  `);

  await step('an empty name adds nobody', `
    loadSampleData();
    currentView = 'people'; syncTabs(); render();
    const before = State.people.length;
    const input = document.querySelector('.ptable tr.add-row .add-name');
    input.value = '   ';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await new Promise(r => setTimeout(r, 60));
    if (State.people.length !== before) return 'a blank person was created';
  `);

  await step('adding someone the filters would hide says so', `
    loadSampleData();
    clearFilters();
    currentView = 'people'; syncTabs(); render();
    Filters.fields.dept = { values: ['Media'] };
    render();
    document.querySelectorAll('.toast').forEach(t => t.remove());

    const input = document.querySelector('.ptable tr.add-row .add-name');
    input.value = 'Hidden By Filters';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await new Promise(r => setTimeout(r, 60));

    if (!State.people.some(p => personName(p) === 'Hidden By Filters')) return 'the person was not added at all';
    const toastEl = document.querySelector('.toast');
    if (!toastEl) return 'no warning that the new person is hidden';
    if (!/hide|hidden/i.test(toastEl.textContent)) return 'unhelpful message: ' + toastEl.textContent;
    clearFilters();
    currentView = 'board'; syncTabs(); render();
  `);

  await step('adding from the table is undoable', `
    loadSampleData();
    clearFilters();
    currentView = 'people'; syncTabs(); render();
    const before = State.people.length;
    const input = document.querySelector('.ptable tr.add-row .add-name');
    input.value = 'Undo Me';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await new Promise(r => setTimeout(r, 60));
    if (State.people.length !== before + 1) return 'nobody was added';
    undo();
    if (State.people.length !== before) return 'undo left ' + State.people.length + ' people';
    currentView = 'board'; syncTabs(); render();
  `);

  /* ---------- selection & drawer ---------- */

  await step('selecting cards reveals the bulk action bar', `
    clearSelection();
    State.people.slice(0, 3).forEach(p => Selection.add(p.id));
    render();
    const bar = document.querySelector('#bulkbar');
    if (bar.hidden) return 'bulk bar stayed hidden';
    if (!/3 people selected/.test(bar.textContent)) return 'bar reads ' + bar.textContent.trim();
    clearSelection();
  `);

  await step('every .hidden panel actually disappears from the page', `
    // The .hidden PROPERTY reading true proves nothing — an author rule that
    // sets display overrides the browser's [hidden] rule. Check what is painted.
    const bad = [];
    for (const sel of ['#filterPanel', '#bulkbar', '#drawer', '#scrim', '#filterCount']) {
      const n = document.querySelector(sel);
      if (!n) { bad.push(sel + ' missing'); continue; }
      const wasHidden = n.hidden;
      n.hidden = true;
      const d = getComputedStyle(n).display;
      if (d !== 'none') bad.push(sel + ' still displays as ' + d);
      n.hidden = wasHidden;
    }
    if (bad.length) return bad.join('; ');
  `);

  await step('clicking the drawer’s X really closes it', `
    loadSampleData();
    const first = State.people[0];
    openPersonDrawer(first.id);
    const drawer = document.querySelector('#drawer');
    if (getComputedStyle(drawer).display === 'none') return 'drawer never appeared';

    const x = drawer.querySelector('.modal-x');
    if (!x) return 'no close button in the drawer';
    x.click();

    if (getComputedStyle(drawer).display !== 'none') return 'drawer is still displayed after clicking X';
    if (drawer.getBoundingClientRect().width !== 0) return 'drawer still occupies ' + drawer.getBoundingClientRect().width + 'px';
    if (getComputedStyle(document.querySelector('#scrim')).display !== 'none') return 'the scrim stayed up';
  `);

  await step('clicking the scrim closes the drawer too', `
    openPersonDrawer(State.people[1].id);
    const scrim = document.querySelector('#scrim');
    scrim.click();
    if (getComputedStyle(document.querySelector('#drawer')).display !== 'none') return 'drawer survived a scrim click';
  `);

  await step('Escape closes the drawer', `
    openPersonDrawer(State.people[2].id);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    if (getComputedStyle(document.querySelector('#drawer')).display !== 'none') return 'drawer survived Escape';
  `);

  await step('the bulk bar disappears again when the selection is cleared', `
    loadSampleData();
    State.people.slice(0, 2).forEach(p => Selection.add(p.id));
    render();
    const bar = document.querySelector('#bulkbar');
    if (getComputedStyle(bar).display === 'none') return 'bulk bar never appeared';
    clearSelection();
    if (getComputedStyle(bar).display !== 'none') return 'bulk bar stayed on screen with nothing selected';
  `);

  await step('the filter panel is closed on load and toggles cleanly', `
    const panel = document.querySelector('#filterPanel');
    panel.hidden = true; render();
    if (getComputedStyle(panel).display !== 'none') return 'filter panel shows while closed';
    document.querySelector('#btnFilter').click();
    if (getComputedStyle(panel).display === 'none') return 'filter panel did not open';
    document.querySelector('#btnFilter').click();
    if (getComputedStyle(panel).display !== 'none') return 'filter panel did not close again';
  `);

  await step('the filter count badge is hidden when no filters are set', `
    clearFilters(); render();
    const badge = document.querySelector('#filterCount');
    if (getComputedStyle(badge).display !== 'none') return 'badge shows "' + badge.textContent + '" with no filters set';
    Filters.fields.dept = { values: ['Media'] };
    render();
    if (getComputedStyle(badge).display === 'none') return 'badge did not appear for an active filter';
    if (badge.textContent !== '1') return 'badge reads ' + badge.textContent;
    clearFilters(); render();
  `);

  await step('the person drawer edits fields and reassigns', `
    const p = State.people[0];
    openPersonDrawer(p.id);
    const drawer = document.querySelector('#drawer');
    if (drawer.hidden) return 'drawer did not open';
    if (drawer.querySelector('.drawer-head h3').textContent !== personName(p)) return 'wrong title';

    const select = drawer.querySelector('select');
    const target = State.lists[1].id;
    select.value = target;
    select.dispatchEvent(new Event('change'));
    if (getPerson(p.id).list !== target) return 'assignment did not stick';

    openPersonDrawer(p.id);
    const input = document.querySelectorAll('#drawer .field-row input')[0];
    input.value = 'Renamed Person';
    input.dispatchEvent(new Event('change'));
    if (personName(getPerson(p.id)) !== 'Renamed Person') return 'field edit did not stick';
    closeDrawer();
    if (!document.querySelector('#drawer').hidden) return 'drawer did not close';
  `);

  /* ---------- people table ---------- */

  await step('people view lists everyone with an assignment badge', `
    currentView = 'people'; syncTabs(); render();
    // The trailing add-a-person row is not one of the people.
    const rows = document.querySelectorAll('.ptable tbody tr:not(.add-row)');
    if (rows.length !== State.people.length) return 'rendered ' + rows.length + ' of ' + State.people.length;
    const headers = Array.from(document.querySelectorAll('.ptable thead th')).map(t => t.textContent.trim());
    if (headers[1] !== 'List') return 'second column is ' + headers[1];
    if (!document.querySelector('.ptable .badge')) return 'no assignment badge';
    currentView = 'board'; syncTabs(); render();
  `);

  /* ---------- export ---------- */

  await step('assignment export covers every person exactly once', `
    const rows = assignmentRows();
    if (rows.length !== State.people.length + 1) return 'exported ' + (rows.length - 1) + ' rows for ' + State.people.length + ' people';
    if (rows[0][0] !== 'List') return 'first header is ' + rows[0][0];
    if (rows[0].length !== State.fields.length + 2) return 'header width is ' + rows[0].length;
    // Names can legitimately repeat, so check the per-list tallies instead.
    const tally = {};
    for (const r of rows.slice(1)) tally[r[0]] = (tally[r[0]] || 0) + 1;
    for (const l of State.lists) {
      const want = membersOf(l.id).length;
      if ((tally[l.name] || 0) !== want) return l.name + ' exported ' + (tally[l.name] || 0) + ' of ' + want;
    }
    if ((tally['Unassigned'] || 0) !== membersOf(null).length) return 'unassigned tally is off';
  `);

  await step('exported workbook can be read back in', `
    const blob = toXlsx([{ name: 'Assignments', rows: assignmentRows() }]);
    const back = await readWorkbook(await blob.arrayBuffer());
    if (back[0].rows.length !== State.people.length + 1) return 'round trip lost rows';
    if (back[0].rows[0][0] !== 'List') return 'round trip lost the header';
  `);

  /* ---------- menus and modals open cleanly ---------- */

  await step('list menu, colour menu and field manager all open', `
    // The Unassigned column also carries data-list (empty), so target a real one.
    const btn = document.querySelector('.column[data-list="' + State.lists[0].id + '"] .col-actions .btn');
    btn.click();
    const menu = document.querySelector('.menu');
    if (!menu) return 'column menu did not open';
    const items = Array.from(menu.querySelectorAll('button')).map(b => b.textContent);
    if (!items.some(t => /Delete list/.test(t))) return 'menu items: ' + items.join(' | ');
    closeMenu();

    openFieldManager();
    const modal = document.querySelector('.modal');
    if (!modal) return 'field manager did not open';
    if (modal.querySelectorAll('tbody tr').length !== State.fields.length) return 'wrong field row count';
    openModals[openModals.length - 1].close();
    if (document.querySelector('.modal')) return 'modal did not close';
  `);

  /* ---------- new list naming ---------- */

  await step('the + Add list button asks for a name instead of using the event', `
    loadSampleData();
    const before = State.lists.length;
    document.querySelector('.add-column').click();
    await new Promise(r => setTimeout(r, 60));

    // It must prompt, not silently create a list.
    if (State.lists.length !== before) return 'created a list without asking';
    const modal = document.querySelector('.modal');
    if (!modal) return 'no name prompt appeared';
    if (!/New list/.test(modal.querySelector('h2').textContent)) return 'wrong dialog: ' + modal.querySelector('h2').textContent;

    const input = modal.querySelector('input[type=text]');
    input.value = 'Wednesday crew';
    Array.from(modal.querySelectorAll('.modal-foot button')).find(b => /Create/.test(b.textContent)).click();
    await new Promise(r => setTimeout(r, 60));

    if (State.lists.length !== before + 1) return 'list was not created';
    const made = State.lists[State.lists.length - 1];
    if (made.name !== 'Wednesday crew') return 'list is named "' + made.name + '"';
  `);

  await step('createList ignores a stray event argument', `
    loadSampleData();
    const before = State.lists.length;
    // Simulate the old bug directly: hand it an event object.
    const p = createList(new PointerEvent('click'));
    await new Promise(r => setTimeout(r, 60));
    const modal = document.querySelector('.modal');
    if (!modal) return 'an event argument was accepted as a name';
    openModals[openModals.length - 1].close();
    await p;
    if (State.lists.length !== before) return 'a list was created from an event';
    if (State.lists.some(l => /object/i.test(l.name))) return 'a list is named after an object';
  `);

  /* ---------- card detail ---------- */

  await step('cards can be reduced to names only, and restored', `
    loadSampleData();
    moveMany(State.people.slice(0, 3).map(p => p.id), State.lists[0].id);
    render();
    const card = () => document.querySelector('.board .card');
    if (!card().querySelector('.card-sub')) return 'no subtitle to begin with';
    if (!card().querySelector('.card-meta')) return 'no chips to begin with';

    commit(() => { State.showSub = false; State.showTags = false; });
    if (card().querySelector('.card-sub')) return 'subtitle still drawn when switched off';
    if (card().querySelector('.card-meta')) return 'chips still drawn when switched off';
    if (!card().querySelector('.card-name').textContent.trim()) return 'the name disappeared too';

    // The field choices must survive being hidden.
    if (!State.subField) return 'hiding the subtitle wiped which field it was';
    if (!State.tagFields.length) return 'hiding chips wiped the chosen fields';

    commit(() => { State.showSub = true; State.showTags = true; });
    if (!card().querySelector('.card-sub')) return 'subtitle did not come back';
    if (!card().querySelector('.card-meta')) return 'chips did not come back';
  `);

  await step('a name-only card shows the name and nothing else', `
    loadSampleData();
    moveMany(State.people.slice(0, 3).map(p => p.id), State.lists[0].id);
    commit(() => { State.showSub = false; State.showTags = false; });

    // Checking for absent elements is not enough — a falsy child rendered as a
    // bare text node ("0") once slipped through exactly that check.
    const c = document.querySelector('.board .card');
    const name = c.querySelector('.card-name').textContent.trim();
    const shown = c.textContent.trim();
    if (shown !== name) return 'card reads "' + shown + '" but the name is "' + name + '"';
  `);

  await step('el() does not render falsy children as text', `
    const node = el('div', {}, ['real', 0, '', false, null, undefined, NaN, 'tail']);
    if (node.textContent !== 'realtail') return 'rendered "' + node.textContent + '"';
    const zeroFromLength = el('div', {}, ['x', [].length && el('span', { text: 'nope' })]);
    if (zeroFromLength.textContent !== 'x') return 'length-guard rendered "' + zeroFromLength.textContent + '"';
  `);

  await step('subtitle and chips toggle independently from the Cards menu', `
    loadSampleData();
    moveMany(State.people.slice(0, 3).map(p => p.id), State.lists[0].id);
    render();
    const card = () => document.querySelector('.board .card');

    document.querySelector('#btnCards').click();
    let items = Array.from(document.querySelectorAll('.menu button'));
    const subItem = items.find(b => /Subtitle/.test(b.textContent));
    if (!subItem) return 'no subtitle toggle; menu: ' + items.map(b => b.textContent).join(' | ');
    subItem.click();

    if (card().querySelector('.card-sub')) return 'subtitle did not switch off';
    if (!card().querySelector('.card-meta')) return 'chips were switched off too';

    document.querySelector('#btnCards').click();
    items = Array.from(document.querySelectorAll('.menu button'));
    items.find(b => /^Show everything/.test(b.textContent)).click();
    if (!card().querySelector('.card-sub') || !card().querySelector('.card-meta')) return '"Show everything" did not restore both';

    document.querySelector('#btnCards').click();
    Array.from(document.querySelectorAll('.menu button')).find(b => /^Name only/.test(b.textContent)).click();
    if (card().querySelector('.card-sub') || card().querySelector('.card-meta')) return '"Name only" left metadata on the card';
  `);

  await step('card detail choice survives a save and reload cycle', `
    loadSampleData();
    commit(() => { State.showSub = false; State.showTags = false; });
    await new Promise(r => setTimeout(r, 800));
    const saved = JSON.parse(localStorage.getItem(wsKey(Index.currentId)));
    if (saved.showSub !== false || saved.showTags !== false) return 'the setting was not saved';
    const restored = migrate(saved);
    if (restored.showSub !== false || restored.showTags !== false) return 'the setting was lost on reload';
    // An older workspace without the keys should still show everything.
    const legacy = migrate({ people: [], lists: [] });
    if (legacy.showSub !== true || legacy.showTags !== true) return 'older workspaces stopped showing metadata';
  `);

  /* ---------- reset ---------- */

  await step('reset sends everyone back to Unassigned but keeps the lists', `
    loadSampleData();
    moveMany(State.people.slice(0, 10).map(p => p.id), State.lists[0].id);
    moveMany(State.people.slice(10, 16).map(p => p.id), State.lists[1].id);
    const lists = State.lists.length, people = State.people.length;

    document.querySelector('#btnReset').click();
    const modal = document.querySelector('.modal');
    if (!modal) return 'reset dialog did not open';
    Array.from(modal.querySelectorAll('.modal-foot button')).find(b => /Reset board/.test(b.textContent)).click();

    if (stats().assigned !== 0) return stats().assigned + ' people are still placed';
    if (State.lists.length !== lists) return 'lists were deleted (' + State.lists.length + ' left)';
    if (State.people.length !== people) return 'people were deleted';
    undo();
    if (stats().assigned !== 16) return 'undo did not restore the placements (' + stats().assigned + ')';
  `);

  await step('reset can clear the lists as well, without deleting people', `
    loadSampleData();
    moveMany(State.people.slice(0, 5).map(p => p.id), State.lists[0].id);
    const people = State.people.length;

    document.querySelector('#btnReset').click();
    const modal = document.querySelector('.modal');
    const clearRadio = Array.from(modal.querySelectorAll('input[type=radio]'))
      .find(r => /Clear the lists/.test(r.parentElement.textContent));
    if (!clearRadio) return 'no option to clear the lists';
    clearRadio.checked = true;
    clearRadio.dispatchEvent(new Event('change'));
    Array.from(modal.querySelectorAll('.modal-foot button')).find(b => /Reset board/.test(b.textContent)).click();

    if (State.lists.length !== 0) return State.lists.length + ' lists survived';
    if (State.people.length !== people) return 'people were deleted along with the lists';
    if (stats().assigned !== 0) return 'someone is still assigned to a deleted list';
  `);

  /* ---------- bulleted export ---------- */

  await step('bulleted text export lists each group and its people', `
    loadSampleData();
    moveMany(State.people.slice(0, 3).map(p => p.id), State.lists[0].id);
    moveMany(State.people.slice(3, 5).map(p => p.id), State.lists[1].id);
    const text = bulletedText();
    const lines = text.split('\\r\\n');

    if (!lines[0].includes(State.name)) return 'workspace name missing from the top';
    for (const l of State.lists) {
      const head = lines.find(x => x.startsWith(l.name + ' ('));
      if (!head) return 'no heading for "' + l.name + '"';
      if (!head.includes('(' + membersOf(l.id).length + ')')) return 'wrong count in "' + head + '"';
    }
    const bullets = lines.filter(x => x.trim().startsWith('•'));
    if (bullets.length !== State.people.length) return bullets.length + ' bullets for ' + State.people.length + ' people';
    for (const p of membersOf(State.lists[0].id)) {
      if (!lines.some(x => x.trim() === '• ' + personName(p))) return 'missing bullet for ' + personName(p);
    }
    if (!lines.some(x => x.startsWith('Unassigned ('))) return 'no Unassigned section';

    // An empty list should say so rather than look broken.
    const empty = State.lists[State.lists.length - 1];
    if (membersOf(empty.id).length === 0 && !lines.some(x => /nobody yet/.test(x))) return 'empty list has no placeholder';
  `);

  await step('the bulleted export appears in the Export menu', `
    loadSampleData();
    document.querySelector('#btnExport').click();
    const items = Array.from(document.querySelectorAll('.menu button'));
    const item = items.find(b => /Bulleted list/.test(b.textContent));
    if (!item) return 'not offered; menu: ' + items.map(b => b.textContent).join(' | ');
    if (item.disabled) return 'offered but disabled even though lists exist';
    closeMenu();
  `);

  /* ---------- menus driven by real mouse input ----------
     Everything here uses genuine press/release events. A menu opened from
     inside another menu once did nothing at all, and element.click() could
     never have caught it. */

  await stepJs('“Move to…” from a row menu actually moves the person', async () => {
    await run(`loadSampleData(); currentView = 'people'; syncTabs(); render();`);
    const target = await run(`const p = State.people[0]; return { id: p.id, list: p.list };`);
    if (target.list) return 'the test person started out already assigned';

    const dots = await boxOf(`document.querySelector('.ptable tbody tr .btn')`);
    if (!dots) return 'no row menu button';
    await realClick(dots.x, dots.y);
    if (!await run(`return !!document.querySelector('.menu');`)) return 'row menu did not open';

    if (!await clickMenuItem('/Move to/')) return 'no "Move to…" item; menu: ' + (await menuItems()).join(' | ');
    await sleep(150);

    const items = await menuItems();
    if (!items.length) return 'the move menu did not open';

    const listName = await run(`return State.lists[1].name;`);
    if (!await clickMenuItem(`/^${listName.replace(/[.*+?^\${}()|[\\]\\\\]/g, '\\\\$&')}/`)) {
      return 'target list not offered; menu: ' + items.join(' | ');
    }

    const after = await run(`
      const p = getPerson(${JSON.stringify(target.id)});
      return { name: getList(p.list)?.name ?? null, menuOpen: !!document.querySelector('.menu') };`);
    if (after.name !== listName) return `expected "${listName}", got ${after.name ? '"' + after.name + '"' : 'unassigned'}`;
    if (after.menuOpen) return 'the menu stayed open after choosing';
    await run(`currentView = 'board'; syncTabs(); render();`);
  });

  await stepJs('“Move everyone here to…” moves a whole column', async () => {
    await run(`
      loadSampleData();
      moveMany(State.people.slice(0, 4).map(p => p.id), State.lists[0].id);
      render();`);

    const dots = await boxOf(`document.querySelector('.column[data-list="' + State.lists[0].id + '"] .col-actions .btn')`);
    if (!dots) return 'no column menu button';
    await realClick(dots.x, dots.y);
    if (!await clickMenuItem('/Move everyone here to/')) {
      return 'no bulk move item; menu: ' + (await menuItems()).join(' | ');
    }
    await sleep(150);

    const dest = await run(`return State.lists[2].name;`);
    if (!await clickMenuItem(`/^${dest}/`)) return 'destination not offered; menu: ' + (await menuItems()).join(' | ');

    const counts = await run(`
      return { from: membersOf(State.lists[0].id).length, to: membersOf(State.lists[2].id).length };`);
    if (counts.from !== 0) return counts.from + ' people were left behind';
    if (counts.to !== 4) return 'destination received ' + counts.to + ' of 4';
  });

  await stepJs('the bulk bar’s “Move to…” moves the whole selection', async () => {
    await run(`
      loadSampleData();
      clearSelection();
      State.people.slice(0, 3).forEach(p => Selection.add(p.id));
      render();`);

    const btn = await boxOf(`Array.from(document.querySelectorAll('#bulkbar button')).find(b => /Move to/.test(b.textContent))`);
    if (!btn) return 'no Move to button on the bulk bar';
    await realClick(btn.x, btn.y);
    await sleep(150);

    const dest = await run(`return State.lists[0].name;`);
    if (!await clickMenuItem(`/^${dest}/`)) return 'destination not offered; menu: ' + (await menuItems()).join(' | ');

    const n = await run(`return membersOf(State.lists[0].id).length;`);
    if (n !== 3) return 'moved ' + n + ' of 3 selected people';
  });

  await stepJs('“Choose colour…” recolours the list', async () => {
    await run(`loadSampleData(); render();`);
    const before = await run(`return State.lists[0].color;`);

    const dots = await boxOf(`document.querySelector('.column[data-list="' + State.lists[0].id + '"] .col-actions .btn')`);
    await realClick(dots.x, dots.y);
    if (!await clickMenuItem('/Choose colour/')) return 'no colour item; menu: ' + (await menuItems()).join(' | ');
    await sleep(150);

    const swatches = await menuItems();
    if (swatches.length < 4) return 'colour menu looks empty: ' + swatches.join(' | ');
    // Deliberately pick a colour the list is not already using.
    const wantIndex = (before + 3) % swatches.length;
    const pick = swatches[wantIndex];
    if (!await clickMenuItem(`/^${pick}$/`)) return 'could not click "' + pick + '"';

    const after = await run(`return State.lists[0].color;`);
    if (after === before) return 'colour did not change (still ' + after + ')';
    if (after !== wantIndex) return 'picked ' + pick + ' (' + wantIndex + ') but got ' + after;
  });

  await stepJs('only one menu is ever open, and clicking away closes it', async () => {
    await run(`loadSampleData(); render();`);

    await realClick(...Object.values(await boxOf(`document.querySelector('#btnExport')`)).slice(0, 2));
    if (await run(`return document.querySelectorAll('.menu').length;`) !== 1) return 'export menu did not open cleanly';

    // Opening another must replace it, not stack.
    const more = await boxOf(`document.querySelector('#btnMore')`);
    await realClick(more.x, more.y);
    const count = await run(`return document.querySelectorAll('.menu').length;`);
    if (count !== 1) return count + ' menus are open at once';

    // A mousedown on empty page space closes it.
    // Empty space in the toolbar's chip strip: outside the menu, and not a
    // card (which would open the drawer and put a scrim over everything).
    await realClick(640, 76);
    if (await run(`return !!document.querySelector('.menu');`)) return 'menu survived a click outside';
    if (await run(`return menuDismiss !== null;`)) return 'the dismiss listener was left behind';
  });

  await stepJs('a chained menu leaves no stale dismiss listener', async () => {
    await run(`loadSampleData(); currentView = 'people'; syncTabs(); render();`);
    const dots = await boxOf(`document.querySelector('.ptable tbody tr .btn')`);
    await realClick(dots.x, dots.y);
    await clickMenuItem('/Move to/');
    await sleep(150);

    // Close the second menu by clicking away, then confirm a fresh menu still
    // responds — the stale-listener bug made every later menu unclickable.
    await realClick(640, 76);
    if (await run(`return !!document.querySelector('.menu');`)) return 'move menu would not close';
    if (await run(`return menuDismiss !== null;`)) return 'a dismiss listener outlived its menu';

    await run(`currentView = 'board'; syncTabs(); render();`);
    const target = await run(`const p = State.people[0]; return { id: p.id };`);
    const colDots = await boxOf(`document.querySelector('.column[data-list=""] .col-actions .btn')`);
    await realClick(colDots.x, colDots.y);
    if (!(await menuItems()).length) return 'a later menu no longer opens';
    if (!await clickMenuItem('/Select all here/')) return 'a later menu item no longer responds';
    if (!await run(`return Selection.size > 0;`)) return 'the later menu item did nothing';
    await run(`clearSelection();`);
  });

  /* ---------- workspaces ---------- */

  // Every workspace test starts from one clean local workspace.
  const freshIndex = `
    try { localStorage.clear(); } catch (e) {}
    Index = { currentId: null, workspaces: [] };
    clearFileLink();
    loadIndex();
    State = blankState();
    History = []; Future = [];
    await doSave();
    render();
  `;

  // newWorkspace() / deleteWorkspace() wait on a dialog; fill it in and confirm.
  // `startMode` picks one of the New-workspace radios by its label.
  const answerDialog = (value, confirmRe, startMode) => `
    await new Promise(r => setTimeout(r, 80));
    const dlg = document.querySelector('.modal');
    if (!dlg) return '__no_dialog__';
    ${value ? `dlg.querySelector('input[type=text]').value = ${JSON.stringify(value)};` : ''}
    ${startMode ? `
      // Each choice is a title line plus a grey detail line — match the title.
      const radioTitle = r => (r.parentElement.querySelector('div') || r.parentElement).textContent.trim();
      const radio = Array.from(dlg.querySelectorAll('input[type=radio]'))
        .find(r => ${startMode}.test(radioTitle(r)));
      if (!radio) return '__no_start_option__:' + Array.from(dlg.querySelectorAll('input[type=radio]')).map(radioTitle).join('|');
      if (radio.disabled) return '__start_option_disabled__';
      radio.checked = true;
      radio.dispatchEvent(new Event('change'));
    ` : ''}
    const btn = Array.from(dlg.querySelectorAll('.modal-foot button')).find(b => ${confirmRe}.test(b.textContent));
    if (!btn) return '__no_confirm__';
    btn.click();
  `;

  await step('a first run starts with exactly one workspace', `
    ${freshIndex}
    if (Index.workspaces.length !== 1) return 'started with ' + Index.workspaces.length + ' workspaces';
    if (!Index.currentId) return 'no current workspace';
    if (currentEntry().kind !== 'local') return 'first workspace is not local';
    if (document.querySelector('#workspaceCount').hidden !== true) return 'the count badge shows for a single workspace';
  `);

  await step('an older single-workspace save is adopted, not discarded', `
    try { localStorage.clear(); } catch (e) {}
    // Exactly what the previous version of the app wrote.
    localStorage.setItem('ulm.workspace.v1', JSON.stringify({
      version: 1, name: 'Legacy Roster',
      fields: [{ key: 'name', label: 'Name', type: 'text' }],
      nameField: 'name', subField: null, tagFields: [],
      people: [{ id: 'PL', data: { name: 'Old Timer' }, list: null, pos: 0, note: '' }],
      lists: [{ id: 'LL', name: 'Old List', color: 1, capacity: null, note: '', collapsed: false }],
      savedAt: 123,
    }));
    Index = { currentId: null, workspaces: [] };
    clearFileLink();
    State = load();

    if (Index.workspaces.length !== 1) return 'migration made ' + Index.workspaces.length + ' workspaces';
    if (State.name !== 'Legacy Roster') return 'loaded "' + State.name + '"';
    if (State.people.length !== 1 || personName(State.people[0]) !== 'Old Timer') return 'people were lost';
    if (State.lists.length !== 1) return 'lists were lost';
    if (currentEntry().name !== 'Legacy Roster') return 'index name is ' + currentEntry().name;
  `);

  await step('creating a workspace switches to it and leaves the first intact', `
    ${freshIndex}
    loadSampleData();
    moveMany(State.people.slice(0, 4).map(p => p.id), State.lists[0].id);
    await doSave();
    const firstId = Index.currentId;
    const firstPeople = State.people.length;

    const p = newWorkspace();
    ${answerDialog('Second roster', '/Create/', '/^Nothing/')}
    await p;

    if (Index.workspaces.length !== 2) return 'have ' + Index.workspaces.length + ' workspaces';
    if (Index.currentId === firstId) return 'did not switch to the new workspace';
    if (State.name !== 'Second roster') return 'new workspace is called "' + State.name + '"';
    if (State.people.length !== 0) return 'new workspace already has ' + State.people.length + ' people';
    if (State.lists.length !== 0) return 'new workspace already has lists';

    // The original must still be on disk, untouched.
    const kept = readWorkspace(firstId);
    if (!kept) return 'the original workspace was lost';
    if (kept.people.length !== firstPeople) return 'original has ' + kept.people.length + ' of ' + firstPeople + ' people';
    if (kept.people.filter(x => x.list).length !== 4) return 'original lost its assignments';
  `);

  await step('switching back restores the other workspace exactly', `
    const ids = Index.workspaces.map(w => w.id);
    const secondId = Index.currentId;
    const firstId = ids.find(i => i !== secondId);

    await switchWorkspace(firstId);
    if (Index.currentId !== firstId) return 'did not switch';
    if (State.name !== 'Sample roster') return 'loaded "' + State.name + '"';
    if (stats().assigned !== 4) return stats().assigned + ' people assigned, expected 4';
    if (document.querySelectorAll('.board .column').length !== 1 + State.lists.length) return 'board did not rebuild';

    await switchWorkspace(secondId);
    if (State.name !== 'Second roster') return 'second workspace came back as "' + State.name + '"';
    if (State.people.length !== 0) return 'second workspace picked up people';
  `);

  await step('unsaved edits are flushed before switching away', `
    ${freshIndex}
    State.name = 'Workspace One';
    await doSave();
    const firstId = Index.currentId;

    const p = newWorkspace();
    ${answerDialog('Workspace Two', '/Create/', '/^Nothing/')}
    await p;
    const secondId = Index.currentId;

    // Change something and switch immediately, without waiting for the timer.
    commit(() => { State.name = 'Renamed In Flight'; });
    await switchWorkspace(firstId);
    const back = readWorkspace(secondId);
    if (!back) return 'the workspace we left was not written';
    if (back.name !== 'Renamed In Flight') return 'lost the last edit; file says "' + back.name + '"';
  `);

  await step('undo history does not leak between workspaces', `
    const other = Index.workspaces.find(w => w.id !== Index.currentId).id;
    loadSampleData();
    moveMany([State.people[0].id], State.lists[0].id);
    if (!History.length) return 'no history to begin with';
    await switchWorkspace(other);
    if (History.length) return History.length + ' undo steps carried across';
    if (Future.length) return 'redo steps carried across';
    if (Selection.size) return 'a selection carried across';
  `);

  await step('a new workspace can carry the same people over', `
    ${freshIndex}
    loadSampleData();
    moveMany(State.people.slice(0, 6).map(p => p.id), State.lists[0].id);
    await doSave();
    const sourceId = Index.currentId;
    const roster = State.people.length;
    const fields = State.fields.length;

    const p = newWorkspace();
    ${answerDialog('Next term', '/Create/', '/^The same people$/')}
    await p;

    if (Index.currentId === sourceId) return 'did not switch to the new workspace';
    if (State.name !== 'Next term') return 'named "' + State.name + '"';
    if (State.people.length !== roster) return 'brought ' + State.people.length + ' of ' + roster + ' people';
    if (State.fields.length !== fields) return 'the columns did not come across';
    if (State.lists.length !== 0) return 'it also brought ' + State.lists.length + ' lists';
    if (stats().assigned !== 0) return 'people arrived already placed';
    if (currentEntry().kind !== 'local') return 'it inherited a file link';

    // And the original is untouched.
    const original = readWorkspace(sourceId);
    if (original.lists.length !== 3) return 'the original lost its lists';
    if (original.people.filter(x => x.list).length !== 6) return 'the original lost its placements';
  `);

  await step('it can carry the lists over too, with nobody placed', `
    ${freshIndex}
    loadSampleData();
    moveMany(State.people.slice(0, 6).map(p => p.id), State.lists[0].id);
    commit(() => { getList(State.lists[0].id).capacity = 15; getList(State.lists[1].id).collapsed = true; });
    await doSave();
    const roster = State.people.length;

    const p = newWorkspace();
    ${answerDialog('Same setup', '/Create/', '/^The same people and lists$/')}
    await p;

    if (State.people.length !== roster) return 'brought ' + State.people.length + ' people';
    if (State.lists.length !== 3) return 'brought ' + State.lists.length + ' lists';
    if (stats().assigned !== 0) return stats().assigned + ' people arrived already placed';
    if (State.lists[0].capacity !== 15) return 'capacities did not come across';
    if (State.lists[1].collapsed) return 'a list arrived collapsed';
    if (State.lists[0].name !== 'Saturday team') return 'list names did not come across';
  `);

  await step('a full copy keeps the placements as they were', `
    ${freshIndex}
    loadSampleData();
    moveMany(State.people.slice(0, 7).map(p => p.id), State.lists[0].id);
    await doSave();

    const p = newWorkspace();
    ${answerDialog('Exact copy', '/Create/', '/^A full copy$/')}
    await p;

    if (stats().assigned !== 7) return stats().assigned + ' placed, expected 7';
    if (State.lists.length !== 3) return 'lists did not come across';
  `);

  await step('the copy options are offered but disabled when there is nothing to copy', `
    ${freshIndex}
    State = blankState(); render();
    const p = newWorkspace();
    await new Promise(r => setTimeout(r, 80));
    const radios = Array.from(document.querySelectorAll('.modal input[type=radio]'));
    if (radios.length !== 4) return 'expected four starting options, got ' + radios.length;
    const title = r => (r.parentElement.querySelector('div') || r.parentElement).textContent.trim();
    const byLabel = t => radios.find(r => t.test(title(r)));
    if (!byLabel(/^Nothing/).checked) return 'an empty workspace did not default to Nothing';
    if (!byLabel(/^The same people$/).disabled) return '"same people" offered with nobody to copy';
    if (!byLabel(/^A full copy$/).disabled) return '"full copy" offered with nothing to copy';
    openModals[openModals.length - 1].close();
    await p;
  `);

  await step('the default is the same people and lists when both exist', `
    ${freshIndex}
    loadSampleData();
    const p = newWorkspace();
    await new Promise(r => setTimeout(r, 80));
    const checked = Array.from(document.querySelectorAll('.modal input[type=radio]')).find(r => r.checked);
    if (!checked) return 'nothing is selected by default';
    const label = checked.parentElement.textContent;
    if (!/The same people and lists/.test(label)) return 'defaults to "' + label.trim().split('\\n')[0] + '"';
    openModals[openModals.length - 1].close();
    await p;
  `);

  await step('a workspace with no name is not created', `
    ${freshIndex}
    loadSampleData();
    const before = Index.workspaces.length;
    const p = newWorkspace();
    await new Promise(r => setTimeout(r, 80));
    Array.from(document.querySelectorAll('.modal-foot button')).find(b => /Create/.test(b.textContent)).click();
    await new Promise(r => setTimeout(r, 60));
    if (Index.workspaces.length !== before) return 'a nameless workspace was created';
    if (!document.querySelector('.modal')) return 'the dialog closed without creating anything';
    openModals[openModals.length - 1].close();
    await p;
  `);

  await step('duplicating gives an independent copy', `
    ${freshIndex}
    loadSampleData();
    await doSave();
    const originalId = Index.currentId;

    await duplicateWorkspace();
    if (Index.workspaces.length !== 2) return 'have ' + Index.workspaces.length + ' workspaces';
    if (Index.currentId === originalId) return 'stayed on the original';
    if (!/\\(copy\\)$/.test(State.name)) return 'copy is called "' + State.name + '"';
    if (State.people.length !== 48) return 'copy has ' + State.people.length + ' people';
    if (currentEntry().kind !== 'local') return 'the copy inherited a file link';

    // Editing the copy must not touch the original.
    commit(() => { State.people[0].data.name = 'Changed In Copy'; });
    await flushSave();
    const original = readWorkspace(originalId);
    if (original.people[0].data.name === 'Changed In Copy') return 'the copy shares data with the original';
  `);

  await step('the workspace menu lists them all and marks the current one', `
    document.querySelector('#btnStorage').click();
    const menu = document.querySelector('.menu');
    if (!menu) return 'workspace menu did not open';
    const labels = Array.from(menu.querySelectorAll('button')).map(b => b.textContent.trim());
    for (const w of Index.workspaces) {
      if (!labels.some(t => t.startsWith(w.name))) return 'missing "' + w.name + '"; menu: ' + labels.join(' | ');
    }
    if (!labels.some(t => /New workspace/.test(t))) return 'no way to create one';
    if (!labels.some(t => /Delete this workspace/.test(t))) return 'no way to delete one';
    const checked = Array.from(menu.querySelectorAll('button')).filter(b => b.querySelector('.check'));
    if (checked.length !== 1) return checked.length + ' entries marked as current';
    if (!checked[0].textContent.startsWith(State.name)) return 'the wrong entry is marked current';
    closeMenu();
    if (document.querySelector('#workspaceCount').hidden) return 'the count badge is hidden with 2 workspaces';
  `);

  await step('deleting a workspace moves you to another one', `
    const doomedId = Index.currentId;
    const doomedName = State.name;
    const survivorId = Index.workspaces.find(w => w.id !== doomedId).id;

    const p = deleteWorkspace(doomedId);
    ${answerDialog(null, '/Delete workspace/')}
    await p;

    if (Index.workspaces.some(w => w.id === doomedId)) return 'it is still listed';
    if (Index.currentId !== survivorId) return 'did not move to the survivor';
    if (State.name === doomedName) return 'still showing the deleted workspace';
    if (localStorage.getItem(wsKey(doomedId))) return 'its data was left behind in storage';
  `);

  await step('deleting the last workspace leaves a fresh empty one', `
    ${freshIndex}
    loadSampleData();
    await doSave();
    const onlyId = Index.currentId;

    const p = deleteWorkspace(onlyId);
    ${answerDialog(null, '/Delete workspace/')}
    await p;

    if (Index.workspaces.length !== 1) return 'ended with ' + Index.workspaces.length + ' workspaces';
    if (Index.currentId === onlyId) return 'kept the deleted id';
    if (State.people.length !== 0) return 'the replacement is not empty';
    if (!document.querySelector('.empty')) return 'the getting-started screen did not appear';
  `);

  await step('the chosen workspace is the one restored after a reload', `
    ${freshIndex}
    State.name = 'Alpha';
    loadSampleData();
    State.name = 'Alpha';
    await doSave();

    const p = newWorkspace();
    ${answerDialog('Beta', '/Create/', '/^Nothing/')}
    await p;
    State.people = [{ id: 'PB', data: { name: 'Beta Person' }, list: null, pos: 0, note: '' }];
    State.fields = [{ key: 'name', label: 'Name', type: 'text' }];
    State.nameField = 'name';
    await doSave();
    if (Index.workspaces.length !== 2) return 'expected 2 workspaces';
  `);

  await reload();

  await step('…and it comes back on Beta, with Alpha still available', `
    if (State.name !== 'Beta') return 'reloaded into "' + State.name + '"';
    if (State.people.length !== 1) return 'Beta has ' + State.people.length + ' people';
    if (Index.workspaces.length !== 2) return 'only ' + Index.workspaces.length + ' workspaces survived';
    const alpha = Index.workspaces.find(w => w.name === 'Alpha');
    if (!alpha) return 'Alpha is missing from the index';
    await switchWorkspace(alpha.id);
    if (State.name !== 'Alpha') return 'switching to Alpha gave "' + State.name + '"';
    if (State.people.length !== 48) return 'Alpha came back with ' + State.people.length + ' people';
  `);

  /* ---------- themes ---------- */

  await step('the theme button offers all three, marking the current one', `
    applyTheme('light');
    document.querySelector('#btnTheme').click();
    const menu = document.querySelector('.menu');
    if (!menu) return 'theme menu did not open';
    const labels = Array.from(menu.querySelectorAll('button')).map(b => b.textContent.trim());
    for (const want of ['Light', 'Dark', 'Panther']) {
      if (!labels.includes(want)) return 'missing ' + want + '; menu: ' + labels.join(' | ');
    }
    const checked = Array.from(menu.querySelectorAll('button')).filter(b => b.querySelector('.check'));
    if (checked.length !== 1) return checked.length + ' themes marked as current';
    if (checked[0].textContent.trim() !== 'Light') return 'wrong theme marked: ' + checked[0].textContent.trim();
    closeMenu();
  `);

  await step('choosing Panther applies and remembers it', `
    applyTheme('panther');
    if (document.documentElement.dataset.theme !== 'panther') return 'not applied';
    if (localStorage.getItem('ulm.theme') !== 'panther') return 'not remembered';

    // A nonsense value must not leave the app unstyled.
    applyTheme('not-a-theme');
    if (document.documentElement.dataset.theme !== 'light') return 'an unknown theme was accepted';
    applyTheme('panther');
  `);

  await step('Panther defines every colour the other themes do', `
    const read = theme => {
      applyTheme(theme);
      const cs = getComputedStyle(document.documentElement);
      const out = {};
      for (const name of ['--bg','--surface','--surface-2','--border','--border-strong','--text',
                          '--muted','--faint','--accent','--accent-fg','--accent-soft','--danger',
                          '--danger-soft','--ok','--c0','--c1','--c2','--c3','--c4','--c5','--c6','--c7',
                          '--c0b','--c1b','--c2b','--c3b','--c4b','--c5b','--c6b','--c7b']) {
        out[name] = cs.getPropertyValue(name).trim();
      }
      return out;
    };
    const light = read('light');
    const panther = read('panther');
    const missing = Object.keys(light).filter(k => !panther[k]);
    if (missing.length) return 'Panther leaves these unset: ' + missing.join(', ');
    const shared = Object.keys(light).filter(k => light[k] === panther[k]);
    if (shared.length > 2) return 'Panther barely differs from light: ' + shared.join(', ');
  `);

  await step('every theme keeps text readable against its background', `
    const lum = value => {
      const m = value.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
      if (!m) return null;
      let h = m[1];
      if (h.length === 3) h = h.split('').map(c => c + c).join('');
      const chan = [0, 2, 4].map(i => {
        const v = parseInt(h.slice(i, i + 2), 16) / 255;
        return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
      });
      return 0.2126 * chan[0] + 0.7152 * chan[1] + 0.0722 * chan[2];
    };
    const ratio = (a, b) => {
      const la = lum(a), lb = lum(b);
      if (la === null || lb === null) return null;
      const [hi, lo] = la > lb ? [la, lb] : [lb, la];
      return (hi + 0.05) / (lo + 0.05);
    };

    const problems = [];
    for (const theme of ['light', 'dark', 'panther']) {
      applyTheme(theme);
      const cs = getComputedStyle(document.documentElement);
      const v = n => cs.getPropertyValue(n).trim();
      const checks = [
        ['text on bg', v('--text'), v('--bg'), 4.5],
        ['text on surface', v('--text'), v('--surface'), 4.5],
        ['muted on surface', v('--muted'), v('--surface'), 4.5],
        ['faint on surface', v('--faint'), v('--surface'), 3],
        ['button label on accent', v('--accent-fg'), v('--accent'), 4.5],
        ['danger on surface', v('--danger'), v('--surface'), 3],
      ];
      for (const [what, fg, bg, min] of checks) {
        const r = ratio(fg, bg);
        if (r === null) { problems.push(theme + ': could not read ' + what); continue; }
        if (r < min) problems.push(theme + ': ' + what + ' is ' + r.toFixed(2) + ':1, needs ' + min);
      }
    }
    if (problems.length) return problems.join('; ');
    applyTheme('light');
  `);

  await step('list colours stay distinguishable in Panther', `
    applyTheme('panther');
    const cs = getComputedStyle(document.documentElement);
    const colours = [0,1,2,3,4,5,6,7].map(i => cs.getPropertyValue('--c' + i).trim());
    if (new Set(colours).size !== 8) return 'some list colours are duplicated: ' + colours.join(', ');
    const tints = [0,1,2,3,4,5,6,7].map(i => cs.getPropertyValue('--c' + i + 'b').trim());
    if (tints.some(t => !t)) return 'a list tint is missing';
    if (new Set(tints).size !== 8) return 'some list tints are duplicated';
    applyTheme('light');
  `);

  /* ---------- storage ---------- */

  await step('the header names the workspace and stays quiet about saving', `
    ${freshIndex}
    State.name = 'Quiet Test';
    render();
    if (FileLink.handle) return 'a file was unexpectedly linked';

    const chip = document.querySelector('#btnStorage');
    const label = chip.querySelector('#storageLabel').textContent.trim();
    if (label !== 'Quiet Test') return 'the chip reads "' + label + '" instead of the workspace name';
    if (/browser|saved|saving/i.test(label)) return 'the chip is still talking about storage';
    if (chip.classList.contains('is-file')) return 'chip is styled as file-linked';
    if (!/saves automatically/i.test(chip.title)) return 'the tooltip does not explain saving: ' + chip.title;

    // No standing badge once a save has settled.
    setSaveState('saved');
    const badge = document.querySelector('#saveState');
    if (getComputedStyle(badge).display !== 'none') return 'a "Saved" badge is still on screen';

    // A save in flight stays quiet for a beat, then says so.
    setSaveState('saving');
    if (getComputedStyle(badge).display !== 'none') return 'it flashes on every keystroke-sized save';
    await new Promise(r => setTimeout(r, 950));
    if (getComputedStyle(badge).display === 'none') return 'a slow save never says anything';
    if (!/saving/i.test(badge.textContent)) return 'slow save reads "' + badge.textContent + '"';

    // Failure is still loud.
    setSaveState('error');
    if (getComputedStyle(badge).display === 'none') return 'a failed save is hidden';
    if (!badge.classList.contains('is-error')) return 'a failed save is not flagged';
    setSaveState('saved');
  `);

  await step('the workspace menu still says plainly where it saves', `
    document.querySelector('#btnStorage').click();
    const items = Array.from(document.querySelectorAll('.menu button')).map(b => b.textContent.trim());
    if (!items.some(t => /saves automatically/i.test(t))) return 'no plain statement; menu: ' + items.join(' | ');
    closeMenu();
  `);

  await step('the storage menu offers to save to a file', `
    document.querySelector('#btnStorage').click();
    const menu = document.querySelector('.menu');
    if (!menu) return 'storage menu did not open';
    const items = Array.from(menu.querySelectorAll('button')).map(b => b.textContent);
    if (!items.some(t => /Save to a file/.test(t))) return 'items: ' + items.join(' | ');
    if (!items.some(t => /Open a workspace file/.test(t))) return 'no open option; items: ' + items.join(' | ');
    if (!items.some(t => /Download a copy/.test(t))) return 'no download option';
    closeMenu();
  `);

  await step('a linked file is written on every save', `
    // Stand in for a real FileSystemFileHandle so the whole save path can run
    // headlessly, where no picker is available.
    let written = [];
    FileLink.handle = {
      name: 'roster-test.json',
      createWritable: async () => ({
        write: async data => { written.push(data); },
        close: async () => {},
      }),
      getFile: async () => new File([written[written.length - 1] ?? ''], 'roster-test.json'),
      queryPermission: async () => 'granted',
      requestPermission: async () => 'granted',
    };
    FileLink.name = 'roster-test.json';
    FileLink.needsPermission = false;

    State = blankState();
    State.name = 'File Linked';
    State.people = [{ id: 'PF', data: { name: 'Filed Person' }, list: null, pos: 0, note: '' }];
    commit(() => {});
    await new Promise(r => setTimeout(r, 900));

    if (!written.length) return 'nothing was written to the file';
    const parsed = JSON.parse(written[written.length - 1]);
    if (parsed.name !== 'File Linked') return 'file holds name ' + parsed.name;
    if (parsed.people.length !== 1) return 'file holds ' + parsed.people.length + ' people';
    if (!localStorage.getItem(wsKey(Index.currentId))) return 'browser copy was not kept as a fallback';
    render();
    if (!document.querySelector('#btnStorage').classList.contains('is-file')) return 'chip does not show the file link';
    if (storageLabel() !== 'roster-test.json') return 'label reads ' + storageLabel();
  `);

  await step('a failing file write falls back to browser storage and warns', `
    FileLink.handle.createWritable = async () => { const e = new Error('gone'); e.name = 'NotFoundError'; throw e; };
    warnedAboutFile = false;
    commit(() => { State.name = 'After Failure'; });
    await new Promise(r => setTimeout(r, 900));

    if (!FileLink.needsPermission) return 'the broken link was not flagged';
    const saved = JSON.parse(localStorage.getItem(wsKey(Index.currentId)));
    if (saved.name !== 'After Failure') return 'browser copy did not keep the change';
    render();
    const chip = document.querySelector('#btnStorage');
    if (!chip.classList.contains('is-broken')) return 'chip does not show the broken link';
    if (!/disconnected/.test(storageLabel())) return 'label reads ' + storageLabel();
  `);

  await step('reconnecting takes the file’s copy when it is newer', `
    const newer = JSON.stringify({
      version: 1, name: 'From The File', fields: [{ key: 'name', label: 'Name', type: 'text' }],
      nameField: 'name', subField: null, tagFields: [],
      people: [{ id: 'PX', data: { name: 'Newer Person' }, list: null, pos: 0, note: '' }],
      lists: [], savedAt: Date.now() + 60000,
    });
    FileLink.handle.createWritable = async () => ({ write: async () => {}, close: async () => {} });
    FileLink.handle.getFile = async () => new File([newer], 'roster-test.json');

    await reconnectLink();
    if (FileLink.needsPermission) return 'still flagged as disconnected';
    if (State.name !== 'From The File') return 'kept the older local copy (' + State.name + ')';
    if (personName(State.people[0]) !== 'Newer Person') return 'people did not come from the file';
  `);

  await step('an older file copy does not clobber newer local work', `
    const older = JSON.stringify({
      version: 1, name: 'Stale File', fields: [{ key: 'name', label: 'Name', type: 'text' }],
      nameField: 'name', subField: null, tagFields: [], people: [], lists: [],
      savedAt: 1000,
    });
    FileLink.handle.getFile = async () => new File([older], 'roster-test.json');
    State.name = 'Fresh Local Work';
    State.savedAt = Date.now();
    await adoptFileContentsIfNewer();
    if (State.name !== 'Fresh Local Work') return 'stale file overwrote local work';
  `);

  await step('unlinking returns to browser-only saving', `
    await unlinkFile();
    if (FileLink.handle) return 'handle was not cleared';
    if (storageLabel() !== 'This browser') return 'label reads ' + storageLabel();
    commit(() => { State.name = 'Local Again'; });
    await new Promise(r => setTimeout(r, 900));
    if (JSON.parse(localStorage.getItem(wsKey(Index.currentId))).name !== 'Local Again') return 'browser save stopped working';
  `);

  await step('everything still works with no File System Access API at all', `
    // Simulate Firefox/Safari: the app must stay fully usable on the local
    // machine, with the file options replaced by a plain explanation.
    const saved = window.showSaveFilePicker;
    const savedOpen = window.showOpenFilePicker;
    delete window.showSaveFilePicker;
    delete window.showOpenFilePicker;
    try {
      if (fileApiSupported()) return 'stub did not take effect';
      await unlinkFile();

      loadSampleData();
      moveMany(State.people.slice(0, 3).map(p => p.id), State.lists[0].id);
      if (membersOf(State.lists[0].id).length !== 3) return 'assigning people broke';

      autoFillList(State.lists[1]);
      const add = Array.from(document.querySelectorAll('.modal-foot button')).find(b => /^Add /.test(b.textContent));
      if (!add) return 'auto-fill unavailable without the file API';
      openModals[openModals.length - 1].close();

      await new Promise(r => setTimeout(r, 800));
      if (!localStorage.getItem(wsKey(Index.currentId))) return 'browser saving broke';

      document.querySelector('#btnStorage').click();
      const items = Array.from(document.querySelectorAll('.menu button')).map(b => b.textContent);
      if (items.some(t => /Save to a file/.test(t))) return 'offered file saving on a browser that cannot do it';
      if (!items.some(t => /Chrome or Edge/.test(t))) return 'no explanation offered; items: ' + items.join(' | ');
      if (!items.some(t => /Save a copy|Download a copy/.test(t))) return 'no export fallback offered';
      closeMenu();

      const rows = assignmentRows();
      if (rows.length !== State.people.length + 1) return 'export broke';
    } finally {
      window.showSaveFilePicker = saved;
      window.showOpenFilePicker = savedOpen;
    }
  `);

  await step('every top-level menu opens and closes without error', `
    loadSampleData();
    const buttons = ['#btnExport', '#btnMore', '#btnStorage'];
    for (const sel of buttons) {
      document.querySelector(sel).click();
      const menu = document.querySelector('.menu');
      if (!menu) return sel + ' opened no menu';
      if (!menu.querySelectorAll('button').length) return sel + ' opened an empty menu';
      closeMenu();
      if (document.querySelector('.menu')) return sel + ' menu would not close';
    }
    // And the per-column menu for both a real list and Unassigned.
    for (const key of [State.lists[0].id, '']) {
      document.querySelector('.column[data-list="' + key + '"] .col-actions .btn').click();
      if (!document.querySelector('.menu')) return 'column menu (' + (key || 'unassigned') + ') did not open';
      closeMenu();
    }
  `);

  await step('the import wizard can be closed at every step', `
    for (const advance of [
      () => {},
      () => { W.sheets = [{ name: 'S', rows: [['Name'], ['A']] }]; stepPreview(); },
      () => { W.sheets = [{ name: 'S', rows: [['Name'], ['A']] }]; W.headerRow = 0; stepPreview(); stepMapping(); },
    ]) {
      openImportWizard();
      advance();
      if (!document.querySelector('.modal')) return 'wizard modal missing';
      document.querySelector('.modal .modal-x').click();
      if (document.querySelector('.modal')) return 'wizard would not close';
    }
  `);

  /* ---------- persistence across a reload ---------- */

  await step('workspace survives a page reload', `
    State = blankState();
    State.name = 'Reload Check';
    State.fields = [{ key: 'name', label: 'Name', type: 'text' }, { key: 'dept', label: 'Dept', type: 'text' }];
    State.lists = [{ id: 'LX', name: 'Kept List', color: 3, capacity: 7, note: '', collapsed: false }];
    State.people = [
      { id: 'PA', data: { name: 'Persist A', dept: 'Ops' }, list: 'LX', pos: 0, note: 'hello' },
      { id: 'PB', data: { name: 'Persist B', dept: 'Eng' }, list: null, pos: 0, note: '' },
    ];
    commit(() => {});
    await new Promise(r => setTimeout(r, 700));   // let the debounced save flush
    if (!localStorage.getItem(wsKey(Index.currentId))) return 'nothing was written to storage';
  `);

  await reload();

  await step('…and comes back with lists, assignments and notes intact', `
    if (State.name !== 'Reload Check') return 'name came back as ' + State.name;
    if (State.people.length !== 2) return 'people count is ' + State.people.length;
    if (State.lists.length !== 1 || State.lists[0].name !== 'Kept List') return 'lists did not survive';
    if (State.lists[0].capacity !== 7) return 'capacity did not survive';
    if (getPerson('PA').list !== 'LX') return 'assignment did not survive';
    if (getPerson('PA').note !== 'hello') return 'note did not survive';
    if (getPerson('PB').list !== null) return 'unassigned person came back assigned';
    if (document.querySelector('#workspaceName').value !== 'Reload Check') return 'header did not reflect the name';
    if (document.querySelectorAll('.board .column').length !== 2) return 'board did not rebuild';
  `);

  await step('a corrupt save falls back to an empty workspace instead of breaking', `
    localStorage.setItem(wsKey(Index.currentId), '{ this is not json');
    const s = load();
    if (!s || !Array.isArray(s.people) || s.people.length !== 0) return 'did not fall back cleanly';
    localStorage.clear();
  `);

  /* ---------- no stray console noise ---------- */

  await sleep(300);
  record('no console errors or uncaught exceptions',
    pageErrors.length ? pageErrors.slice(0, 4).join('\n        ') : null);

  cdp.ws.close();
} catch (e) {
  failures++;
  results.push('FAIL  harness\n        ' + (e.stack || e.message));
} finally {
  chrome.kill();
}

const head = failures ? `${failures} FAILING` : `ALL ${results.length} CHECKS PASSED`;
console.log(`=== ${head} ===\n`);
console.log(results.join('\n'));
process.exit(failures ? 1 : 0);
