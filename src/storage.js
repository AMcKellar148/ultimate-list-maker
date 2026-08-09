/* ============================================================
   Persistence and workspaces.

   A workspace is one roster with its lists. There can be several, listed in
   an index, and you switch between them from the header. Each is either:

     kind: 'local' — kept in browser storage only
     kind: 'file'  — also written straight to a .json on disk (Chrome/Edge),
                     which survives clearing browsing data and syncs if the
                     file sits in a Drive/OneDrive folder

   Browser storage is written for every workspace regardless, so a lost file
   handle or revoked permission never costs data.
   ============================================================ */

const INDEX_KEY = 'ulm.index.v1';
const LEGACY_KEY = 'ulm.workspace.v1';        // the single-workspace layout
const wsKey = id => `ulm.ws.${id}`;
const handleKey = id => `handle:${id}`;

/** @type {{currentId: string|null, workspaces: {id,name,savedAt,kind,fileName?}[]}} */
let Index = { currentId: null, workspaces: [] };

const FileLink = {
  handle: null,           // FileSystemFileHandle, when the current workspace is file-backed
  name: null,
  needsPermission: false, // handle restored, but the user must re-grant access
};

const fileApiSupported = () => typeof window.showSaveFilePicker === 'function';

const WORKSPACE_TYPES = [{
  description: 'List Maker workspace',
  accept: { 'application/json': ['.json'] },
}];

/* ---------- the index ---------- */

const currentEntry = () => Index.workspaces.find(w => w.id === Index.currentId) || null;

function saveIndex() {
  try { localStorage.setItem(INDEX_KEY, JSON.stringify(Index)); } catch { /* full or blocked */ }
}

/** Keep the index in step with the workspace it describes. */
function touchIndex() {
  const entry = currentEntry();
  if (!entry) return;
  entry.name = State.name;
  entry.savedAt = State.savedAt;
  entry.fileName = FileLink.name || undefined;
  saveIndex();
}

function loadIndex() {
  let raw = null;
  try { raw = localStorage.getItem(INDEX_KEY); } catch { /* private mode */ }
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.workspaces)) Index = parsed;
    } catch { /* fall through to a rebuild */ }
  }

  // First run on this browser, or upgrading from the single-workspace layout:
  // adopt whatever was already saved rather than starting people from scratch.
  if (!Index.workspaces.length) {
    const id = uid('w');
    let name = 'Untitled workspace';
    let legacy = null;
    try { legacy = localStorage.getItem(LEGACY_KEY); } catch {}
    if (legacy) {
      try { name = JSON.parse(legacy).name || name; } catch {}
      try { localStorage.setItem(wsKey(id), legacy); } catch {}
    }
    Index = { currentId: id, workspaces: [{ id, name, savedAt: Date.now(), kind: 'local' }] };
    saveIndex();
  }

  if (!Index.workspaces.some(w => w.id === Index.currentId)) {
    Index.currentId = Index.workspaces[0].id;
    saveIndex();
  }
}

function readWorkspace(id) {
  let raw = null;
  try { raw = localStorage.getItem(wsKey(id)); } catch { return null; }
  if (!raw) return null;
  try { return migrate(JSON.parse(raw)); } catch { return null; }
}

/* ---------- saving ---------- */

let saveTimer = null;

async function doSave() {
  if (!State || !Index.currentId) return;
  State.savedAt = Date.now();

  let localOk = true;
  try {
    localStorage.setItem(wsKey(Index.currentId), JSON.stringify(State));
    touchIndex();
  } catch { localOk = false; }

  if (FileLink.handle && !FileLink.needsPermission) {
    try {
      await writeLinkedFile(JSON.stringify(State, null, 2));
      setSaveState('saved');
    } catch (err) {
      setSaveState('error');
      handleFileTrouble(err);
    }
    return;
  }

  if (localOk) setSaveState('saved');
  else {
    setSaveState('error');
    toast('Could not save — browser storage is full. Save this workspace to a file, or delete one you no longer need.', 'error', 12000);
  }
}

function persist() {
  clearTimeout(saveTimer);
  setSaveState('saving');
  saveTimer = setTimeout(doSave, 450);
}

/** Write now rather than on the timer — used before switching away. */
function flushSave() {
  clearTimeout(saveTimer);
  return doSave();
}

function load() {
  loadIndex();
  const state = readWorkspace(Index.currentId);
  if (state) return state;
  // Nothing stored yet for this entry (a brand-new workspace), which is fine;
  // only warn when there was something and it would not parse.
  let raw = null;
  try { raw = localStorage.getItem(wsKey(Index.currentId)); } catch {}
  if (raw) toast('That workspace looked damaged, so we started it fresh.', 'error', 10000);
  return blankState();
}

/* ---------- remembering file handles ----------
   A FileSystemFileHandle survives structured cloning, so IndexedDB can hold
   it; localStorage only takes strings. */

const HANDLE_DB = 'ulm-handles';
const HANDLE_STORE = 'kv';

/* IndexedDB can sit there doing nothing if the database is blocked by another
   tab, so nothing here is ever allowed to wedge start-up. */
function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(label + ' timed out')), ms)),
  ]);
}

function idb() {
  return withTimeout(new Promise((resolve, reject) => {
    const req = indexedDB.open(HANDLE_DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(HANDLE_STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('another tab is holding the database'));
  }), 3000, 'opening local database');
}

async function idbSet(key, value) {
  const db = await idb();
  await withTimeout(new Promise((resolve, reject) => {
    const tx = db.transaction(HANDLE_STORE, 'readwrite');
    tx.objectStore(HANDLE_STORE).put(value, key);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  }), 3000, 'saving the file link');
  db.close();
}

async function idbGet(key) {
  const db = await idb();
  const value = await withTimeout(new Promise((resolve, reject) => {
    const tx = db.transaction(HANDLE_STORE, 'readonly');
    const req = tx.objectStore(HANDLE_STORE).get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }), 3000, 'reading the saved file link');
  db.close();
  return value;
}

async function idbDelete(key) {
  const db = await idb();
  await withTimeout(new Promise((resolve, reject) => {
    const tx = db.transaction(HANDLE_STORE, 'readwrite');
    tx.objectStore(HANDLE_STORE).delete(key);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  }), 3000, 'forgetting the file link');
  db.close();
}

/* ---------- file linking for the current workspace ---------- */

function clearFileLink() {
  FileLink.handle = null;
  FileLink.name = null;
  FileLink.needsPermission = false;
}

async function adoptHandle(handle) {
  FileLink.handle = handle;
  FileLink.name = handle.name;
  FileLink.needsPermission = false;
  const entry = currentEntry();
  if (entry) { entry.kind = 'file'; entry.fileName = handle.name; saveIndex(); }
  try { await idbSet(handleKey(Index.currentId), handle); } catch { /* link just won't survive a reload */ }
}

async function unlinkFile() {
  const id = Index.currentId;
  clearFileLink();
  const entry = currentEntry();
  if (entry) { entry.kind = 'local'; delete entry.fileName; saveIndex(); }
  try { await idbDelete(handleKey(id)); } catch {}
}

async function writeLinkedFile(json) {
  const writable = await FileLink.handle.createWritable();
  await writable.write(json);
  await writable.close();
}

async function readLinkedFile() {
  const file = await FileLink.handle.getFile();
  const text = await file.text();
  return text.trim() ? migrate(JSON.parse(text)) : null;
}

/** Called from a click: choose a file and start saving this workspace to it. */
async function linkNewFile() {
  if (!fileApiSupported()) {
    toast('This browser can’t save straight to a file. Use Chrome or Edge, or keep using browser storage with Export for backups.', 'error', 11000);
    return false;
  }
  let handle;
  try {
    handle = await window.showSaveFilePicker({
      suggestedName: `${slug(State.name)}.json`,
      types: WORKSPACE_TYPES,
    });
  } catch (err) {
    if (err.name !== 'AbortError') toast('Could not open that file: ' + err.message, 'error', 9000);
    return false;
  }
  await adoptHandle(handle);
  try {
    await writeLinkedFile(JSON.stringify(State, null, 2));
  } catch (err) {
    await unlinkFile();
    toast('Could not write to that file: ' + err.message, 'error', 11000);
    return false;
  }
  setSaveState('saved');
  render();
  toast(`“${State.name}” now saves to ${FileLink.name}. Keep it in a synced folder and you get backups and history for free.`, 'ok', 9000);
  return true;
}

/** Called from a click: open a workspace file as its own workspace. */
async function openLinkedFile() {
  if (!fileApiSupported()) return importWorkspace();   // download-style fallback

  let handle;
  try {
    [handle] = await window.showOpenFilePicker({ types: WORKSPACE_TYPES, multiple: false });
  } catch (err) {
    if (err.name !== 'AbortError') toast('Could not open that file: ' + err.message, 'error', 9000);
    return false;
  }

  let incoming;
  try {
    const file = await handle.getFile();
    const parsed = JSON.parse(await file.text());
    if (!parsed || !Array.isArray(parsed.people)) throw new Error('not a workspace file');
    incoming = migrate(parsed);
  } catch {
    toast('That doesn’t look like a workspace file.', 'error', 8000);
    return false;
  }

  // Already open as a workspace? Just switch to it rather than duplicating.
  for (const w of Index.workspaces) {
    if (w.kind !== 'file') continue;
    try {
      const known = await idbGet(handleKey(w.id));
      if (known && await known.isSameEntry(handle)) {
        await switchWorkspace(w.id);
        toast(`Switched to “${w.name}”.`, 'ok');
        return true;
      }
    } catch { /* unreadable handle — treat as not a match */ }
  }

  await flushSave();
  const id = uid('w');
  Index.workspaces.push({ id, name: incoming.name, savedAt: Date.now(), kind: 'file', fileName: handle.name });
  Index.currentId = id;
  saveIndex();

  clearFileLink();
  State = incoming;
  History = []; Future = [];
  Selection.clear();
  clearFilters();
  $('#search').value = '';
  await adoptHandle(handle);
  await doSave();
  render();
  toast(`Opened “${State.name}” from ${handle.name}.`, 'ok');
  return true;
}

/* ---------- switching ---------- */

/** Load whichever workspace the index points at, including its file link. */
async function activateCurrent() {
  const entry = currentEntry();
  clearFileLink();
  History = []; Future = [];
  Selection.clear();
  clearFilters();
  const search = $('#search');
  if (search) search.value = '';

  State = readWorkspace(Index.currentId) || blankState();
  if (entry && entry.kind === 'file') await restoreCurrentLink();
}

async function switchWorkspace(id) {
  if (id === Index.currentId) return;
  if (!Index.workspaces.some(w => w.id === id)) return;
  await flushSave();
  Index.currentId = id;
  saveIndex();
  await activateCurrent();
  render();
  setSaveState('saved');
}

/* Most new workspaces are the same roster again for a new term, so the usual
   case should not mean re-importing everybody. */
function buildNewWorkspaceState(from, mode, name) {
  if (mode === 'blank') {
    const fresh = blankState();
    fresh.name = name;
    return fresh;
  }

  const copy = migrate(JSON.parse(JSON.stringify(from)));
  copy.name = name;
  copy.savedAt = null;
  if (mode === 'full') return copy;

  if (mode === 'people') copy.lists = [];        // keep the roster, drop the lists
  copy.lists.forEach(l => { l.collapsed = false; });
  copy.people.forEach((p, i) => { p.list = null; p.pos = i; });
  return copy;
}

/** @returns {Promise<{name:string, mode:string}|null>} */
function askNewWorkspace(from) {
  const people = from.people.length;
  const lists = from.lists.length;

  return new Promise(resolve => {
    let done = false;
    const finish = v => { if (!done) { done = true; resolve(v); } };
    let mode = lists ? 'lists' : (people ? 'people' : 'blank');

    const input = el('input', {
      type: 'text', placeholder: 'e.g. Autumn intake, Summer programme',
      onkeydown: e => { if (e.key === 'Enter') { e.preventDefault(); submit(); } },
    });

    const choice = (value, label, detail, disabled) => el('label.fval', {
      style: {
        alignItems: 'flex-start', fontSize: '13px', fontWeight: '500',
        color: disabled ? 'var(--faint)' : 'var(--text)', marginBottom: '4px',
      },
    }, [
      el('input', {
        type: 'radio', name: 'ws-start', checked: mode === value, disabled,
        style: { marginTop: '3px' },
        onchange: () => { mode = value; },
      }),
      el('span', {}, [el('div', { text: label }), el('div.hint', { text: detail })]),
    ]);

    const submit = () => {
      const name = input.value.trim();
      if (!name) { input.focus(); return; }
      finish({ name, mode });
      m.close();
    };

    const m = openModal({
      title: 'New workspace',
      body: [
        el('div.field-row', {}, [el('label', { text: 'Name' }), input]),
        el('div.field-row', { style: { marginBottom: 0 } }, [
          el('label', { text: 'Start with' }),
          choice('blank', 'Nothing', 'An empty workspace.'),
          choice('people', 'The same people',
            people ? `All ${plural(people, 'person', 'people')} from “${from.name}”, with no lists yet.`
                   : 'There is nobody to copy yet.', !people),
          choice('lists', 'The same people and lists',
            lists ? `${plural(people, 'person', 'people')} and ${plural(lists, 'list')}, with nobody placed yet.`
                  : 'There are no lists to copy yet.', !lists || !people),
          choice('full', 'A full copy',
            people ? 'Everything exactly as it is now, placements included.' : 'There is nothing to copy yet.', !people),
        ]),
      ],
      foot: [
        el('div.spacer'),
        el('button.btn', { type: 'button', text: 'Cancel', onclick: () => { finish(null); m.close(); } }),
        el('button.btn.btn-primary', { type: 'button', text: 'Create', onclick: submit }),
      ],
      onClose: () => finish(null),
    });
    setTimeout(() => input.focus(), 30);
  });
}

async function newWorkspace() {
  await flushSave();
  const from = State;
  const answer = await askNewWorkspace(from);
  if (!answer) return null;
  const { name, mode } = answer;

  const id = uid('w');
  Index.workspaces.push({ id, name, savedAt: Date.now(), kind: 'local' });
  Index.currentId = id;
  saveIndex();

  // A new workspace is its own thing — it must never write to the file the
  // one we copied from is linked to.
  clearFileLink();
  History = []; Future = [];
  Selection.clear();
  clearFilters();
  const search = $('#search');
  if (search) search.value = '';

  State = buildNewWorkspaceState(from, mode, name);
  await doSave();
  render();

  toast(mode === 'blank'
    ? `Created “${name}”. Import a roster to get started.`
    : `Created “${name}” with ${plural(State.people.length, 'person', 'people')}.`, 'ok', 7000);
  return id;
}

async function duplicateWorkspace() {
  await flushSave();
  const copy = migrate(JSON.parse(JSON.stringify(State)));
  copy.name = `${State.name} (copy)`;

  const id = uid('w');
  Index.workspaces.push({ id, name: copy.name, savedAt: Date.now(), kind: 'local' });
  Index.currentId = id;
  saveIndex();

  // A copy is its own thing — it must not write over the original's file.
  clearFileLink();
  History = []; Future = [];
  Selection.clear();
  State = copy;
  await doSave();
  render();
  toast(`Copied to “${copy.name}”. It saves in this browser until you give it a file.`, 'ok', 8000);
}

async function deleteWorkspace(id) {
  const entry = Index.workspaces.find(w => w.id === id);
  if (!entry) return;

  const ok = await confirmDialog({
    title: `Delete “${entry.name}”?`,
    message: entry.kind === 'file'
      ? `This removes the workspace from the app. The file ${entry.fileName || ''} stays on your computer, so you can open it again later.`
      : 'This workspace is only stored in this browser, so deleting it cannot be undone. Download a copy first if you might want it back.',
    confirmLabel: 'Delete workspace',
    danger: true,
  });
  if (!ok) return;

  Index.workspaces = Index.workspaces.filter(w => w.id !== id);
  try { localStorage.removeItem(wsKey(id)); } catch {}
  try { await idbDelete(handleKey(id)); } catch {}

  if (!Index.workspaces.length) {
    const fresh = uid('w');
    Index.workspaces.push({ id: fresh, name: 'Untitled workspace', savedAt: Date.now(), kind: 'local' });
    Index.currentId = fresh;
    saveIndex();
    clearFileLink();
    State = blankState();
    History = []; Future = [];
    await doSave();
  } else if (Index.currentId === id) {
    Index.currentId = Index.workspaces[0].id;
    saveIndex();
    await activateCurrent();
  } else {
    saveIndex();
  }
  render();
  toast(`Deleted “${entry.name}”.`, 'ok');
}

/* ---------- restoring a link on start-up / switch ---------- */

/** @returns {'granted'|'prompt'|null} */
async function restoreCurrentLink() {
  if (!fileApiSupported() || typeof indexedDB === 'undefined') return null;
  let handle;
  try { handle = await idbGet(handleKey(Index.currentId)); } catch { return null; }
  if (!handle || typeof handle.queryPermission !== 'function') return null;

  FileLink.handle = handle;
  FileLink.name = handle.name;

  let permission = 'prompt';
  try { permission = await handle.queryPermission({ mode: 'readwrite' }); } catch {}

  if (permission === 'granted') {
    FileLink.needsPermission = false;
    await adoptFileContentsIfNewer();
    return 'granted';
  }
  // Chrome forgets the grant when the browser restarts; re-asking needs a click.
  FileLink.needsPermission = true;
  return 'prompt';
}

/** Must be called from a user gesture. */
async function reconnectLink() {
  if (!FileLink.handle) return false;
  let permission = 'denied';
  try { permission = await FileLink.handle.requestPermission({ mode: 'readwrite' }); } catch {}
  if (permission !== 'granted') {
    toast('Still not connected — your work is being saved in this browser meanwhile.', 'error', 8000);
    return false;
  }
  FileLink.needsPermission = false;
  await adoptFileContentsIfNewer();
  render();
  toast(`Reconnected to ${FileLink.name}.`, 'ok');
  return true;
}

/** The file wins if it was saved more recently than our local copy — that's
 *  what makes a Drive-synced file behave sensibly across two machines. */
async function adoptFileContentsIfNewer() {
  try {
    const fromFile = await readLinkedFile();
    if (!fromFile) {                       // empty file: seed it from what we have
      await writeLinkedFile(JSON.stringify(State, null, 2));
      return;
    }
    if ((fromFile.savedAt || 0) > (State.savedAt || 0)) {
      State = fromFile;
      Selection.clear();
      touchIndex();
      toast('Loaded the newer copy from the file.', '', 6000);
    }
  } catch (err) {
    handleFileTrouble(err);
  }
}

/* ---------- failure handling ---------- */

let warnedAboutFile = false;

function handleFileTrouble(err) {
  FileLink.needsPermission = true;
  if (warnedAboutFile) return;
  warnedAboutFile = true;
  toast(`Lost contact with ${FileLink.name || 'the workspace file'} (${err.name || 'error'}). Your work is still being saved in this browser — reconnect from the workspace menu when you can.`, 'error', 0);
  render();
}

/* ---------- the workspace menu ---------- */

function storageLabel() {
  if (!FileLink.handle) return 'This browser';
  return FileLink.needsPermission ? `${FileLink.name} (disconnected)` : FileLink.name;
}

const whereLabel = w => w.kind === 'file' ? (w.fileName || 'a file') : 'this browser';

function openWorkspaceMenu(anchor) {
  const linked = !!FileLink.handle;
  const others = Index.workspaces.filter(w => w.id !== Index.currentId);

  const items = [{ header: Index.workspaces.length > 1 ? 'Switch workspace' : 'Workspace' }];

  for (const w of Index.workspaces) {
    const current = w.id === Index.currentId;
    items.push({
      // The index name only catches up on save, so read the live one for the
      // workspace on screen — otherwise a just-typed rename looks ignored.
      label: `${current ? State.name : w.name}  ·  ${whereLabel(w)}`,
      icon: w.kind === 'file' ? 'file' : 'board',
      checked: current,
      onClick: current ? undefined : () => switchWorkspace(w.id),
    });
  }

  items.push('sep',
    { label: 'New workspace…', icon: 'plus', onClick: newWorkspace },
    { label: 'Open a workspace file…', icon: 'upload', onClick: openLinkedFile },
    'sep',
    { header: 'This workspace' },
    // Said plainly, once, where someone would go looking for it.
    { label: linked
        ? (FileLink.needsPermission ? `Not connected to ${FileLink.name}` : `Saves automatically to ${FileLink.name}`)
        : 'Saves automatically on this computer',
      icon: linked ? 'file' : 'check', disabled: true },
  );

  if (fileApiSupported()) {
    if (linked) {
      if (FileLink.needsPermission) {
        items.push({ label: `Reconnect to ${FileLink.name}`, icon: 'check', onClick: reconnectLink });
      }
      items.push({ label: 'Save to a different file…', icon: 'file', onClick: linkNewFile });
      items.push({ label: 'Stop saving to the file', icon: 'x', onClick: async () => {
        const ok = await confirmDialog({
          title: 'Stop saving to the file?',
          message: `${FileLink.name} keeps everything it has now. From here on “${State.name}” saves in this browser only — which is erased if you clear browsing data.`,
          confirmLabel: 'Stop using the file',
        });
        if (!ok) return;
        await unlinkFile();
        persist();
        render();
        toast('Now saving in this browser only.', '', 7000);
      } });
    } else {
      items.push({ label: 'Save to a file…', icon: 'file', onClick: linkNewFile });
    }
  } else {
    items.push({ label: 'Saving to a file needs Chrome or Edge', disabled: true });
  }

  items.push(
    { label: 'Duplicate this workspace', icon: 'plus', onClick: duplicateWorkspace },
    { label: 'Download a copy…', icon: 'upload', onClick: exportWorkspace },
    { label: 'Delete this workspace…', icon: 'trash', danger: true,
      onClick: () => deleteWorkspace(Index.currentId) },
  );

  openPopupMenu(anchor, items);
}
