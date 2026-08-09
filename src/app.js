/* ============================================================
   Bootstrap: rendering pipeline, header actions, export /
   backup, keyboard shortcuts.
   ============================================================ */

let currentView = 'board';

/* ---------- render pipeline ---------- */

function render() {
  rememberScroll();
  renderView();
  renderChips();
  renderFilterPanel();
  renderBulkBar();

  $('#btnUndo').disabled = !History.length;
  $('#btnRedo').disabled = !Future.length;

  /* The chip names the workspace, not the storage. Where it saves is a detail
     for the menu; testers read "This browser" as something needing action. */
  const chip = $('#btnStorage');
  $('#storageLabel').textContent = State.name || 'Untitled workspace';
  chip.classList.toggle('is-file', !!FileLink.handle && !FileLink.needsPermission);
  chip.classList.toggle('is-broken', !!FileLink.handle && FileLink.needsPermission);

  const count = $('#workspaceCount');
  const total = Index.workspaces.length;
  count.hidden = total < 2;
  count.textContent = `${Index.workspaces.findIndex(w => w.id === Index.currentId) + 1}/${total}`;

  const where = FileLink.handle
    ? (FileLink.needsPermission
        ? `Not connected to ${FileLink.name} — click to reconnect`
        : `Saves automatically to ${FileLink.name}`)
    : 'Saves automatically on this computer';
  chip.title = total > 1 ? `${where} · ${total} workspaces — click to switch` : where;
  const nameInput = $('#workspaceName');
  if (document.activeElement !== nameInput) nameInput.value = State.name;
  document.title = State.name && State.name !== 'Untitled workspace' ? `${State.name} — Ultimate List Maker` : 'Ultimate List Maker';
}

function renderView() {
  const mount = $('#view');
  if (currentView === 'people') renderPeople(mount);
  else renderBoard(mount);
}

/* ---------- export ---------- */

/** Rows for a flat "everyone and their list" sheet. */
function assignmentRows() {
  const header = ['List', ...State.fields.map(f => f.label), 'Notes'];
  const body = [];
  const emit = listId => {
    const label = listId ? getList(listId).name : 'Unassigned';
    for (const p of membersOf(listId)) {
      body.push([label, ...State.fields.map(f => String(personValue(p, f.key) ?? '')), p.note || '']);
    }
  };
  State.lists.forEach(l => emit(l.id));
  emit(null);
  return [header, ...body];
}

function exportAssignments(format) {
  const rows = assignmentRows();
  const base = `${slug(State.name)}-lists-${stamp()}`;
  if (format === 'csv') download(toCsv(rows), base + '.csv', 'text/csv;charset=utf-8');
  else download(toXlsx([{ name: 'Assignments', rows }]), base + '.xlsx');
  toast(`Exported ${plural(State.people.length, 'person', 'people')}.`, 'ok');
}

function exportPerList() {
  const cols = ['#', ...State.fields.map(f => f.label), 'Notes'];
  const sheetFor = (name, listId) => ({
    name,
    rows: [cols, ...membersOf(listId).map((p, i) => [i + 1, ...State.fields.map(f => String(personValue(p, f.key) ?? '')), p.note || ''])],
  });
  const sheets = [...State.lists.map(l => sheetFor(l.name, l.id))];
  if (membersOf(null).length) sheets.push(sheetFor('Unassigned', null));
  if (!sheets.length) return toast('There are no lists to export yet.', 'error');
  download(toXlsx(sheets), `${slug(State.name)}-by-list-${stamp()}.xlsx`);
  toast(`Exported ${plural(sheets.length, 'sheet')}.`, 'ok');
}

/** Each list as a heading followed by its people — the thing you paste into
 *  an email or print and hand out. */
function bulletedText() {
  const lines = [State.name, '='.repeat(State.name.length), ''];

  const block = (title, listId) => {
    const members = membersOf(listId);
    lines.push(`${title} (${members.length})`);
    if (!members.length) lines.push('  (nobody yet)');
    for (const p of members) lines.push(`  • ${personName(p)}`);
    lines.push('');
  };

  for (const l of State.lists) block(l.name, l.id);
  if (membersOf(null).length) block('Unassigned', null);

  return lines.join('\r\n');       // CRLF so Notepad shows the line breaks
}

function exportBulletedText() {
  if (!State.lists.length && !State.people.length) return toast('Nothing to export yet.', 'error');
  download(bulletedText(), `${slug(State.name)}-lists-${stamp()}.txt`, 'text/plain;charset=utf-8');
  toast('Exported a bulleted list of every group.', 'ok');
}

function exportWorkspace() {
  download(JSON.stringify(State, null, 2), `${slug(State.name)}-workspace-${stamp()}.json`, 'application/json');
  toast('Workspace saved to your Downloads folder.', 'ok');
}

async function importWorkspace() {
  const input = el('input', { type: 'file', accept: '.json,application/json', style: { display: 'none' } });
  document.body.append(input);
  input.onchange = async () => {
    const file = input.files[0];
    input.remove();
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (!data || !Array.isArray(data.people)) throw new Error('bad shape');
      const ok = await confirmDialog({
        title: 'Replace this workspace?',
        message: `“${data.name || 'Untitled'}” has ${plural((data.people || []).length, 'person', 'people')} and ${plural((data.lists || []).length, 'list')}. Your current workspace will be replaced — Ctrl+Z can undo it.`,
        confirmLabel: 'Replace', danger: true,
      });
      if (!ok) return;
      commit(() => {
        State = migrate(data);
        Selection.clear();
        clearFilters();
      });
      $('#search').value = '';
      toast('Workspace loaded.', 'ok');
    } catch {
      toast('That doesn’t look like a workspace file.', 'error');
    }
  };
  input.click();
}

/* ---------- card detail ---------- */

function openCardsMenu(anchor) {
  const subName = State.subField ? fieldLabel(State.subField) : null;
  const tagNames = State.tagFields.map(fieldLabel).join(', ');
  const set = (sub, tags) => commit(() => { State.showSub = sub; State.showTags = tags; });

  openPopupMenu(anchor, [
    { header: 'Show on each card' },
    { label: subName ? `Subtitle — ${subName}` : 'Subtitle (none chosen)',
      checked: State.showSub && !!subName, disabled: !subName,
      onClick: () => set(!State.showSub, State.showTags) },
    { label: tagNames ? `Chips — ${tagNames}` : 'Chips (none chosen)',
      checked: State.showTags && !!State.tagFields.length, disabled: !State.tagFields.length,
      onClick: () => set(State.showSub, !State.showTags) },
    'sep',
    { label: 'Name only', icon: 'check', onClick: () => set(false, false) },
    { label: 'Show everything', icon: 'check', onClick: () => set(true, true) },
    'sep',
    { label: 'Choose which fields…', icon: 'edit', onClick: openFieldManager },
  ]);
}

/* ---------- reset ---------- */

function openResetDialog() {
  const assigned = stats().assigned;
  const lists = State.lists.length;
  if (!assigned && !lists) return toast('The board is already empty.', '', 4000);

  let mode = 'unassign';
  const radio = (value, label, hint) => el('label.fval', {
    style: { alignItems: 'flex-start', fontSize: '13px', fontWeight: '500', color: 'var(--text)', marginBottom: '4px' },
  }, [
    el('input', { type: 'radio', name: 'reset-mode', checked: mode === value, style: { marginTop: '3px' },
      onchange: () => { mode = value; } }),
    el('span', {}, [el('div', { text: label }), el('div.hint', { text: hint })]),
  ]);

  const m = openModal({
    title: 'Reset the board',
    body: [
      el('p.hint', { style: { marginTop: 0 },
        text: `Nobody is ever deleted — this only clears where people have been placed. ${plural(State.people.length, 'person', 'people')} stay in the workspace, and Ctrl+Z undoes it.` }),
      radio('unassign', 'Send everyone back to Unassigned',
        `Clears ${plural(assigned, 'placement')} and keeps your ${plural(lists, 'list')}.`),
      radio('clear', 'Clear the lists as well',
        lists ? `Also deletes ${plural(lists, 'list')}, so you can start from scratch.` : 'There are no lists to delete.'),
    ],
    foot: [
      el('div.spacer'),
      el('button.btn', { type: 'button', text: 'Cancel', onclick: () => m.close() }),
      el('button.btn.btn-danger', { type: 'button', text: 'Reset board', onclick: () => {
        commit(() => {
          for (const p of State.people) p.list = null;
          if (mode === 'clear') State.lists = [];
          renumber(null);
          Selection.clear();
        });
        m.close();
        toast(mode === 'clear'
          ? 'Board reset and lists cleared. Ctrl+Z undoes it.'
          : 'Everyone is back in Unassigned. Ctrl+Z undoes it.', 'ok', 7000);
      } }),
    ],
  });
}

/* ---------- menus ---------- */

function openExportMenu(anchor) {
  const has = State.people.length > 0;
  openPopupMenu(anchor, [
    { header: 'Share the results' },
    { label: 'Assignments (Excel)', icon: 'file', disabled: !has, onClick: () => exportAssignments('xlsx') },
    { label: 'Assignments (CSV)', icon: 'file', disabled: !has, onClick: () => exportAssignments('csv') },
    { label: 'One sheet per list (Excel)', icon: 'file', disabled: !State.lists.length, onClick: exportPerList },
    { label: 'Bulleted list per group (text)', icon: 'file', disabled: !State.lists.length, onClick: exportBulletedText },
    { label: 'Print / save as PDF', icon: 'print', disabled: !has, onClick: printBoard },
    'sep',
    { header: 'Workspace' },
    { label: 'Workspaces…', icon: 'board', onClick: () => openWorkspaceMenu($('#btnStorage')) },
    { label: 'Open a workspace file…', icon: 'upload', onClick: openLinkedFile },
    { label: 'Download a copy…', icon: 'upload', onClick: exportWorkspace },
  ]);
}

function openMoreMenu(anchor) {
  openPopupMenu(anchor, [
    { label: State.lists.length ? 'Add several lists…' : 'Set up lists…', icon: 'board', onClick: openListSetup },
    { label: 'Fill every list…', icon: 'users', onClick: openFillAll, disabled: !State.lists.length },
    'sep',
    { label: 'Fields & card layout…', icon: 'edit', onClick: openFieldManager },
    { label: 'Import people…', icon: 'upload', onClick: openImportWizard },
    'sep',
    { label: 'Reset the board…', icon: 'move', onClick: openResetDialog },
    { label: 'Start over (clear everything)', icon: 'trash', danger: true, onClick: async () => {
        const ok = await confirmDialog({ title: 'Clear everything?', message: 'People, lists and fields are all removed. Export a backup first if you might want this back.', confirmLabel: 'Clear everything', danger: true });
        if (ok) { commit(() => { State = blankState(); Selection.clear(); clearFilters(); }); $('#search').value = ''; }
      } },
    'sep',
    { label: 'Keyboard shortcuts', icon: 'board', onClick: showShortcuts },
  ]);
}

function printBoard() {
  if (currentView !== 'board') { currentView = 'board'; syncTabs(); render(); }
  setTimeout(() => window.print(), 60);
}

function showShortcuts() {
  const rows = [
    ['Ctrl / ⌘ + F', 'Jump to search'],
    ['Ctrl / ⌘ + Z', 'Undo'],
    ['Ctrl / ⌘ + Shift + Z', 'Redo'],
    ['Ctrl / ⌘ + I', 'Import people'],
    ['Ctrl / ⌘ + P', 'Print the board'],
    ['Space', 'Tick the focused card'],
    ['Enter', 'Open the focused card'],
    ['Right-click a card', 'Move / edit / delete'],
    ['Esc', 'Close panel, or clear selection'],
  ];
  const m = openModal({
    title: 'Keyboard shortcuts',
    body: el('table.ptable', { style: { fontSize: '13px' } }, [el('tbody', {}, rows.map(([k, v]) =>
      el('tr', {}, [el('td', { style: { fontWeight: '600', whiteSpace: 'nowrap' } }, [k]), el('td', { text: v })])))]),
    foot: [el('div.spacer'), el('button.btn.btn-primary', { type: 'button', text: 'Got it', onclick: () => m.close() })],
  });
}

/* ---------- sample data ---------- */

function loadSampleData() {
  const first = 'Avery Blake Cameron Dana Elliot Frankie Gray Harper Indigo Jordan Kai Logan Morgan Noor Oakley Parker Quinn Riley Sage Tatum Emerson Rowan Skyler Justice Marlow Reese Shiloh Ellis'.split(' ');
  const last = 'Nguyen Okafor Rivera Patel Kowalski Haddad Bergström Silva Fitzgerald Adeyemi Larsen Moreau Castillo Novak Yamamoto Weaver Delgado Kirk Bhatt Osei Lindqvist Romero'.split(' ');
  const depts = ['Operations', 'Outreach', 'Facilities', 'Hospitality', 'Media'];
  const roles = ['Lead', 'Assistant', 'Volunteer', 'Coordinator'];
  const avail = ['Weekdays', 'Weekends', 'Evenings', 'Anytime'];
  const regions = ['North', 'South', 'East', 'West'];

  const pick = (arr, i) => arr[i % arr.length];
  const people = Array.from({ length: 48 }, (_, i) => ({
    id: uid('p'),
    data: {
      name: `${pick(first, i * 7 + 3)} ${pick(last, i * 5 + 1)}`,
      dept: pick(depts, i * 3 + 1),
      role: pick(roles, i * 2),
      avail: pick(avail, i * 5 + 2),
      region: pick(regions, i * 3),
      years: String((i * 7) % 14 + 1),
    },
    list: null, pos: i, note: '',
  }));

  commit(() => {
    State = {
      ...blankState(),
      name: 'Sample roster',
      fields: [
        { key: 'name', label: 'Name', type: 'text' },
        { key: 'dept', label: 'Department', type: 'text' },
        { key: 'role', label: 'Role', type: 'text' },
        { key: 'avail', label: 'Availability', type: 'text' },
        { key: 'region', label: 'Region', type: 'text' },
        { key: 'years', label: 'Years served', type: 'number' },
      ],
      nameField: 'name', subField: 'dept', tagFields: ['role', 'avail'],
      people,
      lists: [
        { id: uid('l'), name: 'Saturday team', color: 1, capacity: 12, note: '', collapsed: false },
        { id: uid('l'), name: 'Sunday team', color: 2, capacity: 12, note: '', collapsed: false },
        { id: uid('l'), name: 'On call', color: 3, capacity: null, note: '', collapsed: false },
      ],
    };
  });
  toast('Loaded a sample roster — drag people into the lists to try it out.', 'ok', 8000);
}

/* ---------- wiring ---------- */

function syncTabs() {
  $$('.tab').forEach(t => t.classList.toggle('is-active', t.dataset.view === currentView));
}

const THEMES = [
  { id: 'light',   label: 'Light',   swatch: '#f4f6f8' },
  { id: 'dark',    label: 'Dark',    swatch: '#161b22' },
  // A palette inspired by the film — deep black, vibranium purple, silver.
  { id: 'panther', label: 'Panther', swatch: 'linear-gradient(135deg, #08060e 45%, #b06cff)' },
];

function applyTheme(theme) {
  const chosen = THEMES.some(t => t.id === theme) ? theme : 'light';
  document.documentElement.dataset.theme = chosen;
  try { localStorage.setItem('ulm.theme', chosen); } catch {}
}

function openThemeMenu(anchor) {
  const current = document.documentElement.dataset.theme;
  openPopupMenu(anchor, [
    { header: 'Theme' },
    ...THEMES.map(t => ({
      label: t.label,
      swatch: t.swatch,
      checked: current === t.id,
      onClick: () => applyTheme(t.id),
    })),
  ]);
}

async function init() {
  State = load();

  const savedTheme = (() => { try { return localStorage.getItem('ulm.theme'); } catch { return null; } })();
  applyTheme(savedTheme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));

  /* header */
  $('#workspaceName').addEventListener('change', e => commit(() => { State.name = e.target.value.trim() || 'Untitled workspace'; }));
  $('#workspaceName').addEventListener('keydown', e => { if (e.key === 'Enter') e.target.blur(); });
  $('#btnImport').addEventListener('click', openImportWizard);
  $('#btnExport').addEventListener('click', e => openExportMenu(e.currentTarget));
  $('#btnMore').addEventListener('click', e => openMoreMenu(e.currentTarget));
  $('#btnStorage').addEventListener('click', e => openWorkspaceMenu(e.currentTarget));
  $('#btnTheme').addEventListener('click', e => openThemeMenu(e.currentTarget));

  $$('.tab').forEach(tab => tab.addEventListener('click', () => {
    currentView = tab.dataset.view;
    syncTabs();
    render();
  }));

  /* toolbar */
  let searchTimer = null;
  $('#search').addEventListener('input', e => {
    clearTimeout(searchTimer);
    const v = e.target.value;
    searchTimer = setTimeout(() => { Filters.q = v.trim(); renderView(); renderChips(); }, 160);
  });

  $('#btnFilter').addEventListener('click', e => {
    const panel = $('#filterPanel');
    panel.hidden = !panel.hidden;
    e.currentTarget.setAttribute('aria-expanded', String(!panel.hidden));
    renderFilterPanel();
  });

  $('#btnUndo').addEventListener('click', () => { if (!undo()) toast('Nothing left to undo.'); });
  $('#btnRedo').addEventListener('click', () => { if (!redo()) toast('Nothing to redo.'); });
  $('#btnAddPerson').addEventListener('click', () => addPersonTo(null));
  // Starting from nothing means naming several lists, so open the fuller
  // dialog then; once the board exists, one more list is a single prompt.
  $('#btnAddList').addEventListener('click', () => State.lists.length ? createList() : openListSetup());
  $('#btnCards').addEventListener('click', e => openCardsMenu(e.currentTarget));
  $('#btnFillAll').addEventListener('click', openFillAll);
  $('#btnReset').addEventListener('click', openResetDialog);

  /* keyboard */
  document.addEventListener('keydown', e => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
    const mod = e.ctrlKey || e.metaKey;

    if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
    if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); return; }
    if (mod && e.key.toLowerCase() === 'f') { e.preventDefault(); $('#search').focus(); $('#search').select(); return; }
    if (mod && e.key.toLowerCase() === 'i') { e.preventDefault(); openImportWizard(); return; }

    if (e.key === 'Escape') {
      if (openMenuNode) { closeMenu(); return; }
      if (openModals.length) { openModals[openModals.length - 1].close(); return; }
      if (!$('#drawer').hidden) { closeDrawer(); return; }
      if (Selection.size) { clearSelection(); return; }
      if (typing && e.target.id === 'search') { e.target.value = ''; Filters.q = ''; render(); }
    }
  });

  /* clicking empty board space clears the selection */
  $('#view').addEventListener('mousedown', e => {
    if (e.target.id === 'view' || e.target.classList.contains('board')) clearSelection();
  });

  /* a stray drop outside a column shouldn't navigate the browser away */
  document.addEventListener('dragover', e => { if (dragPayload || dragListId) e.preventDefault(); });
  document.addEventListener('drop', e => {
    if (!dragPayload && !dragListId) return;
    e.preventDefault();
    removeIndicator();
    clearColumnMarks();
    dragPayload = null;
    dragListId = null;
  });

  window.addEventListener('resize', () => closeMenu());

  syncTabs();
  render();
  setSaveState('saved');

  /* If this workspace was file-backed last session, pick it back up. Chrome
     keeps the grant within a session but drops it on restart, so we may need
     a click. */
  const link = await restoreCurrentLink();
  if (link) {
    render();
    if (link === 'prompt') {
      toast(`Reconnect to ${FileLink.name} to keep saving there.`, '', 0, {
        label: 'Reconnect',
        run: reconnectLink,
      });
    }
  }
}

document.addEventListener('DOMContentLoaded', init);
