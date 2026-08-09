/* ============================================================
   Kanban board: columns, cards, drag & drop, multi-select.
   ============================================================ */

const Selection = new Set();
let dragPayload = null;      // person ids currently being dragged
let dragListId = null;       // list being dragged to a new position
let dropIndicator = null;

/* A column holding hundreds of people costs more to draw than it is worth
   reading — nobody scrolls a 400-card column, they filter. So each column
   renders a slice until the user asks for more. Drawing the cards is the
   single biggest cost in a board render, so this cap is what keeps a big
   roster feeling instant. */
const COLUMN_PAGE = 80;
const COLUMN_PAGE_MORE = 200;
const columnLimits = new Map();      // column key -> how many cards to draw
const columnKey = listId => listId || '_none';

/* ---------- board ---------- */

function renderBoard(mount) {
  if (!State.people.length && !State.lists.length) return renderEmptyState(mount);

  const board = el('div.board' + (Selection.size ? '.has-selection' : ''));
  board.append(renderColumn(null));
  for (const list of State.lists) board.append(renderColumn(list));
  board.append(el('button.add-column', {
    type: 'button',
    onclick: () => State.lists.length ? createList() : openListSetup(),
  }, [icon('plus'), State.lists.length ? 'Add list' : 'Set up lists']));

  wireBoardDelegation(board);
  mount.replaceChildren(board);
  restoreScroll(board);
}

function renderColumn(list) {
  const listId = list ? list.id : null;
  const all = membersOf(listId);
  const shown = all.filter(matchesPerson);        // filtered-out people are simply not drawn
  const matching = shown.length;
  const color = list ? listColorVar(list.color) : 'var(--border-strong)';

  const col = el('section.column', {
    class: (list ? '' : 'is-unassigned ') + (list?.collapsed ? 'is-collapsed' : ''),
    dataset: { list: listId || '' },
    style: { '--col': color },
  });

  /* header */
  /* Since filtered-out people are hidden entirely, this badge is the only clue
     that a column holds more than you can see — so "how many of how many"
     takes priority, and capacity moves to the tooltip while filtering. */
  const hiding = matching !== all.length;
  const count = el('span.col-count', {
    text: hiding ? `${matching} of ${all.length}` : String(all.length),
  });
  if (list?.capacity) {
    if (all.length > list.capacity) count.classList.add('is-over');
    else if (all.length === list.capacity) count.classList.add('is-full');
    if (!hiding) count.textContent = `${all.length}/${list.capacity}`;
    count.title = `${all.length} in this list · capacity ${list.capacity}`
      + (all.length > list.capacity ? ` — ${all.length - list.capacity} over` : '');
  } else if (hiding) {
    count.title = `${all.length - matching} more hidden by the filters`;
  }

  /* Collapsed lists show their name as plain text: a text box keeps its own
     intrinsic size when turned sideways, which left a gap under the label.
     Renaming is a thing you do with the list open anyway. */
  const title = !list
    ? el('div.col-title', { text: 'Unassigned', title: 'People not yet placed in a list' })
    : list.collapsed
      ? el('div.col-title', { text: list.name, title: list.name })
      : el('input.col-title', {
          value: list.name, spellcheck: false, 'aria-label': 'List name',
          // Without this, dragging to select the text would drag the column.
          draggable: 'false',
          onchange: e => commit(() => { getList(list.id).name = e.target.value.trim() || 'Untitled list'; }),
          onkeydown: e => { if (e.key === 'Enter') e.target.blur(); },
        });

  const head = el('div.col-head', {
    // Grab a list by its header to reorder it. Unassigned stays put.
    draggable: list ? 'true' : null,
    title: list ? 'Drag to reorder this list' : null,
    ondragstart: list ? (e => onColumnDragStart(e, list)) : null,
    ondragend: list ? onColumnDragEnd : null,
  }, [
    list && el('button.btn', { type: 'button', class: 'btn-ghost', title: list.collapsed ? 'Expand' : 'Collapse',
      style: { width: '22px', height: '22px', padding: 0, flex: 'none' },
      onclick: () => commit(() => { getList(list.id).collapsed = !list.collapsed; }) }, [icon(list.collapsed ? 'right' : 'left')]),
    title, count,
    el('div.col-actions', {}, [
      el('button.btn', { type: 'button', title: 'List options', 'aria-label': 'List options',
        onclick: e => openColumnMenu(e.currentTarget, list) }, [icon('dots')]),
    ]),
  ]);
  col.append(head);
  wireListReorderTarget(col, list);
  if (list?.collapsed) {
    // A collapsed column has no card list to drop into, so the whole strip
    // becomes the target and anyone dropped lands at the end.
    wireCollapsedDropTarget(col, list);
    return col;
  }

  /* body */
  const body = el('div.col-body', { dataset: { drop: columnKey(listId) } });
  if (!shown.length) {
    body.append(el('div.col-empty', {
      text: all.length ? 'No one here matches the filters' : (list ? 'Drop people here' : 'Everyone has been placed'),
    }));
  } else {
    const limit = columnLimits.get(columnKey(listId)) ?? COLUMN_PAGE;
    for (const p of shown.slice(0, limit)) body.append(renderCard(p));

    const hidden = shown.length - limit;
    if (hidden > 0) {
      body.append(el('button.btn.btn-sm', {
        type: 'button',
        style: { width: '100%', justifyContent: 'center', color: 'var(--muted)', borderStyle: 'dashed' },
        text: `Show ${Math.min(hidden, COLUMN_PAGE_MORE)} more (${hidden} not shown)`,
        onclick: () => { columnLimits.set(columnKey(listId), limit + COLUMN_PAGE_MORE); render(); },
      }));
    }
  }
  wireDropTarget(body, listId);
  col.append(body);

  /* footer */
  /* Each column footer offers the one action that suits it: a list gets filled
     from people who already exist, while Unassigned is where a brand-new
     person lands. Creating someone directly into a list read as out of place. */
  col.append(el('div.col-foot', {}, [
    list
      ? el('button.btn.btn-sm', {
          type: 'button', title: 'Fill this list with people matching the current filters',
          onclick: () => autoFillList(list),
        }, [icon('users'), 'Auto-fill…'])
      : el('button.btn.btn-sm', { type: 'button', onclick: () => addPersonTo(null) }, [icon('plus'), 'Add person']),
  ]));

  return col;
}

/* Cards carry no listeners of their own — a board can hold hundreds, and
   wiring each one individually dominated render time. Everything is handled
   by delegation on the board (see wireBoardDelegation). */
function renderCard(p) {
  const selected = Selection.has(p.id);

  const check = el('input.card-check', {
    type: 'checkbox', checked: selected, 'aria-label': 'Select ' + personName(p),
  });

  const top = el('div.card-top', {}, [check, el('div.card-name', { text: personName(p) })]);

  // A subtitle like "1" or "CG" means nothing on its own, so name the field it
  // came from. Longer values ("Hospitality") already speak for themselves.
  const raw = State.showSub ? personSub(p) : '';
  const sub = raw && (/^\d+$/.test(raw) || raw.length <= 3)
    ? `${fieldLabel(State.subField)}: ${raw}`
    : raw;

  const tags = (State.showTags ? State.tagFields : [])
    .map(k => ({ k, v: String(personValue(p, k) ?? '').trim() }))
    .filter(t => t.v)
    .map(t => el('span.tag', { text: t.v, title: `${fieldLabel(t.k)}: ${t.v}` }));

  return el('article.card', {
    draggable: 'true',
    tabindex: '0',
    class: selected ? 'is-selected' : '',
    dataset: { person: p.id },
  }, [top, sub && el('div.card-sub', { text: sub }), tags.length && el('div.card-meta', {}, tags)]);
}

const cardIdFrom = e => e.target.closest?.('.card')?.dataset.person || null;

function wireBoardDelegation(board) {
  board.addEventListener('click', e => {
    if (e.target.classList.contains('card-check')) return;      // the change handler owns it
    const id = cardIdFrom(e);
    if (id) openPersonDrawer(id);
  });

  board.addEventListener('change', e => {
    if (!e.target.classList.contains('card-check')) return;
    const id = cardIdFrom(e);
    if (id) toggleSelect(id, e.target.checked);
  });

  board.addEventListener('contextmenu', e => {
    const id = cardIdFrom(e);
    if (!id) return;
    e.preventDefault();
    openCardMenu({ x: e.clientX, y: e.clientY }, getPerson(id));
  });

  board.addEventListener('keydown', e => {
    const id = cardIdFrom(e);
    if (!id) return;
    if (e.key === 'Enter') { e.preventDefault(); openPersonDrawer(id); }
    if (e.key === ' ') { e.preventDefault(); toggleSelect(id, !Selection.has(id)); }
  });

  board.addEventListener('dragstart', e => {
    const card = e.target.closest?.('.card');
    if (card) onCardDragStart(e, card);
  });

  board.addEventListener('dragend', e => {
    const card = e.target.closest?.('.card');
    if (card) onCardDragEnd(card);
  });
}

/* ---------- selection ---------- */

function toggleSelect(id, on) {
  if (on) Selection.add(id); else Selection.delete(id);
  render();
}

function clearSelection(rerender = true) {
  if (!Selection.size) return;
  Selection.clear();
  if (rerender) render();
}

function renderBulkBar() {
  const bar = $('#bulkbar');
  if (!Selection.size) { bar.hidden = true; bar.replaceChildren(); return; }

  bar.hidden = false;
  bar.replaceChildren(
    el('strong', { text: plural(Selection.size, 'person', 'people') + ' selected' }),
    el('button.btn.btn-sm.btn-primary', { type: 'button', onclick: e => openMoveMenu(e.currentTarget, Array.from(Selection)) }, [icon('move'), 'Move to…']),
    el('button.btn.btn-sm', { type: 'button', text: 'Unassign', disabled: !Array.from(Selection).some(id => getPerson(id)?.list), onclick: () => moveMany(Array.from(Selection), null) }),
    el('button.btn.btn-sm.btn-danger', { type: 'button', onclick: deleteSelected }, [icon('trash'), 'Delete']),
    el('button.btn.btn-sm.btn-ghost', { type: 'button', text: 'Clear', onclick: () => clearSelection() }),
  );
}

async function deleteSelected() {
  const ids = Array.from(Selection);
  const ok = await confirmDialog({
    title: `Delete ${plural(ids.length, 'person', 'people')}?`,
    message: 'They will be removed from the workspace entirely. You can undo this with Ctrl+Z.',
    confirmLabel: 'Delete', danger: true,
  });
  if (!ok) return;
  commit(() => {
    State.people = State.people.filter(p => !Selection.has(p.id));
    Selection.clear();
  });
  toast(`Deleted ${plural(ids.length, 'person', 'people')}.`, 'ok');
}

/* ---------- moving ---------- */

function moveMany(ids, listId, index = null) {
  const targets = ids.map(getPerson).filter(Boolean);
  if (!targets.length) return;

  commit(() => {
    if (index == null) {
      // Append to the end of the target column.
      const base = membersOf(listId).length;
      targets.forEach((p, i) => { p.list = listId; p.pos = base + i; });
    } else {
      // Insert at a specific slot: give existing members whole numbers and
      // squeeze the newcomers into the gap before renumbering.
      const rest = membersOf(listId).filter(p => !ids.includes(p.id));
      rest.forEach((p, i) => { p.pos = i < index ? i : i + targets.length; });
      targets.forEach((p, i) => { p.list = listId; p.pos = index + i; });
    }
    renumber(listId);
  });
}

function openMoveMenu(anchor, ids) {
  const current = new Set(ids.map(id => getPerson(id)?.list || null));
  const only = current.size === 1 ? Array.from(current)[0] : undefined;

  openPopupMenu(anchor, [
    { header: 'Move to' },
    { label: 'Unassigned', swatch: 'var(--border-strong)', checked: only === null, onClick: () => moveMany(ids, null) },
    ...(State.lists.length ? ['sep'] : []),
    ...State.lists.map(l => ({
      label: l.name + (l.capacity ? `  (${membersOf(l.id).length}/${l.capacity})` : ''),
      swatch: listColorVar(l.color),
      checked: only === l.id,
      onClick: () => moveMany(ids, l.id),
    })),
    'sep',
    { label: 'New list…', icon: 'plus', onClick: async () => { const id = await createList(); if (id) moveMany(ids, id); } },
  ]);
}

function openCardMenu(anchor, p) {
  const ids = Selection.has(p.id) && Selection.size > 1 ? Array.from(Selection) : [p.id];
  openPopupMenu(anchor, [
    { label: ids.length > 1 ? `Move ${ids.length} people…` : 'Move to…', icon: 'move', onClick: () => setTimeout(() => openMoveMenu(anchor, ids), 0) },
    { label: 'Edit details', icon: 'edit', onClick: () => openPersonDrawer(p.id), disabled: ids.length > 1 },
    'sep',
    { label: ids.length > 1 ? `Delete ${ids.length} people` : 'Delete', icon: 'trash', danger: true, onClick: () => {
        ids.forEach(id => Selection.add(id));
        renderBulkBar();
        deleteSelected();
      } },
  ]);
}

/* ---------- drag & drop ---------- */

function onCardDragStart(e, card) {
  const id = card.dataset.person;
  // Dragging a card that is part of a multi-selection drags the whole selection.
  dragPayload = (Selection.has(id) && Selection.size > 1) ? Array.from(Selection) : [id];
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', dragPayload.join(','));
  card.classList.add('is-dragging');
  document.body.classList.add('is-dragging-card');
}

function onCardDragEnd(card) {
  card.classList.remove('is-dragging');
  document.body.classList.remove('is-dragging-card');
  removeIndicator();
  dragPayload = null;
}

function removeIndicator() {
  dropIndicator?.remove();
  dropIndicator = null;
  $$('.column.is-dragover').forEach(c => c.classList.remove('is-dragover'));
}

function wireDropTarget(body, listId) {
  body.addEventListener('dragover', e => {
    if (!dragPayload) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    body.closest('.column')?.classList.add('is-dragover');

    if (!dropIndicator) dropIndicator = el('div.card-drop-line');
    const after = cardAfterPoint(body, e.clientY);
    if (after) body.insertBefore(dropIndicator, after);
    else body.append(dropIndicator);
  });

  body.addEventListener('dragleave', e => {
    if (!body.contains(e.relatedTarget)) body.closest('.column')?.classList.remove('is-dragover');
  });

  body.addEventListener('drop', e => {
    if (!dragPayload) return;
    e.preventDefault();
    e.stopPropagation();

    // Work out the insertion index from where the indicator ended up.
    const siblings = Array.from(body.children).filter(n => n.classList.contains('card'));
    let index = siblings.length;
    if (dropIndicator && dropIndicator.parentNode === body) {
      const before = Array.from(body.children).indexOf(dropIndicator);
      index = Array.from(body.children).slice(0, before).filter(n => n.classList.contains('card')).length;
    }
    const ids = dragPayload;
    removeIndicator();
    dragPayload = null;
    moveMany(ids, listId, index);
  });
}

/* ---------- reordering lists ---------- */

function onColumnDragStart(e, list) {
  // The name box and the buttons in the header keep their own behaviour.
  if (e.target.closest('input, button')) { e.preventDefault(); return; }
  dragListId = list.id;
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', 'list:' + list.id);
  e.currentTarget.closest('.column')?.classList.add('is-list-dragging');
}

function onColumnDragEnd() {
  dragListId = null;
  clearColumnMarks();
}

function clearColumnMarks() {
  $$('.column').forEach(c => c.classList.remove('is-drop-before', 'is-drop-after', 'is-list-dragging'));
}

/** Highlight which side of `col` the dragged list would land on. */
function markColumnDrop(col, before) {
  $$('.column').forEach(c => {
    if (c !== col) c.classList.remove('is-drop-before', 'is-drop-after');
  });
  col.classList.toggle('is-drop-before', before);
  col.classList.toggle('is-drop-after', !before);
}

function wireListReorderTarget(col, list) {
  const leftHalf = e => {
    const r = col.getBoundingClientRect();
    return e.clientX < r.left + r.width / 2;
  };

  col.addEventListener('dragover', e => {
    if (!dragListId) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    markColumnDrop(col, leftHalf(e));
  });

  col.addEventListener('drop', e => {
    if (!dragListId) return;
    e.preventDefault();
    e.stopPropagation();
    const dragged = dragListId;
    const before = leftHalf(e);
    dragListId = null;
    clearColumnMarks();
    // `list` is null for Unassigned, which always sits first — dropping there
    // means "make this the first list".
    moveListNextTo(dragged, list ? list.id : null, list ? before : false);
  });
}

function moveListNextTo(draggedId, targetId, before) {
  commit(() => {
    if (draggedId === targetId) return false;
    const from = State.lists.findIndex(l => l.id === draggedId);
    if (from < 0) return false;

    const wasOrder = State.lists.map(l => l.id).join();
    const [moved] = State.lists.splice(from, 1);

    let to;
    if (targetId === null) to = 0;                       // dropped on Unassigned
    else {
      to = State.lists.findIndex(l => l.id === targetId);
      if (to < 0) to = State.lists.length;
      else if (!before) to += 1;
    }
    State.lists.splice(to, 0, moved);

    if (State.lists.map(l => l.id).join() === wasOrder) return false;   // nothing actually moved
  });
}

/** Drops onto a collapsed column: no ordering to choose, so append to the end.
 *  The result would otherwise be invisible, so say what happened. */
function wireCollapsedDropTarget(col, list) {
  col.addEventListener('dragover', e => {
    if (!dragPayload) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    col.classList.add('is-dragover');
  });

  col.addEventListener('dragleave', e => {
    if (!col.contains(e.relatedTarget)) col.classList.remove('is-dragover');
  });

  col.addEventListener('drop', e => {
    if (!dragPayload) return;
    e.preventDefault();
    e.stopPropagation();
    const ids = dragPayload.slice();
    removeIndicator();
    dragPayload = null;
    moveMany(ids, list.id);
    toast(`Moved ${plural(ids.length, 'person', 'people')} into “${list.name}”, which is collapsed.`, 'ok', 5000);
  });
}

/** The first card whose midpoint is below the cursor. */
function cardAfterPoint(body, y) {
  for (const card of body.children) {
    if (!card.classList.contains('card')) continue;
    const r = card.getBoundingClientRect();
    if (y < r.top + r.height / 2) return card;
  }
  return null;
}

/* ---------- column menu ---------- */

function openColumnMenu(anchor, list) {
  const listId = list ? list.id : null;
  const members = membersOf(listId);
  const visibleIds = members.filter(matchesPerson).map(p => p.id);

  const items = [
    { label: `Select all here (${visibleIds.length})`, icon: 'check', disabled: !visibleIds.length,
      onClick: () => { visibleIds.forEach(id => Selection.add(id)); render(); } },
    { label: 'Move everyone here to…', icon: 'move', disabled: !members.length,
      onClick: () => setTimeout(() => openMoveMenu(anchor, members.map(p => p.id)), 0) },
    { label: 'Sort by name', icon: 'sortDown', disabled: members.length < 2,
      onClick: () => commit(() => {
        members.slice().sort((a, b) => compareValues(personName(a), personName(b), 'text')).forEach((p, i) => { p.pos = i; });
      }) },
  ];

  if (list) {
    items.unshift(
      { label: 'Auto-fill from filters…', icon: 'users', onClick: () => autoFillList(list) },
      'sep',
    );
    items.push('sep',
      { header: 'Colour' },
      { label: 'Choose colour…', icon: 'edit', onClick: () => setTimeout(() => openColorMenu(anchor, list), 0) },
      { label: list.capacity ? `Capacity: ${list.capacity}` : 'Set capacity…', icon: 'users', onClick: () => setCapacity(list) },
      'sep',
      { label: 'Duplicate list (empty)', icon: 'plus', onClick: () => commit(() => {
          const copy = { id: uid('l'), name: list.name + ' (copy)', color: (list.color + 1) % LIST_COLORS, capacity: list.capacity, note: '', collapsed: false };
          State.lists.splice(State.lists.indexOf(list) + 1, 0, copy);
        }) },
      { label: 'Move list left', icon: 'left', disabled: State.lists.indexOf(list) === 0, onClick: () => shiftList(list, -1) },
      { label: 'Move list right', icon: 'right', disabled: State.lists.indexOf(list) === State.lists.length - 1, onClick: () => shiftList(list, 1) },
      'sep',
      { label: 'Delete list', icon: 'trash', danger: true, onClick: () => deleteList(list) },
    );
  }
  openPopupMenu(anchor, items);
}

/* ---------- auto-fill ---------- */

/** Everyone the current search + field filters allow, minus whoever the
 *  chosen source excludes. The assignment filter is deliberately ignored —
 *  the "take from" choice below is the explicit version of that. */
function autoFillCandidates(list, source) {
  return State.people.filter(p =>
    matchesPerson(p) && (source === 'unassigned' ? !p.list : p.list !== list.id));
}

function shuffled(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function autoFillList(list) {
  let source = 'unassigned';
  let amount = list.capacity ? 'capacity' : 'all';
  let limit = '';
  let order = 'current';

  const here = () => membersOf(list.id).length;
  const room = () => Math.max(0, (list.capacity || 0) - here());

  function toTake() {
    const n = autoFillCandidates(list, source).length;
    if (amount === 'capacity') return Math.min(n, room());
    if (amount === 'atmost') return Math.min(n, Math.max(0, parseInt(limit, 10) || 0));
    return n;
  }

  const radio = (name, value, current, label, onPick, disabled) =>
    el('label.fval', { style: { fontSize: '13px', color: disabled ? 'var(--faint)' : 'var(--text)' } }, [
      el('input', {
        type: 'radio', name, checked: value === current, disabled,
        onchange: () => { onPick(value); refresh(); },
      }),
      el('span', { text: label }),
    ]);

  function body() {
    const filtersOn = activeFilterCount() > 0 || !!Filters.q;
    const nUnassigned = autoFillCandidates(list, 'unassigned').length;
    const nOthers = autoFillCandidates(list, 'others').length;

    return [
      el('p.hint', { style: { marginTop: 0 }, text: filtersOn
        ? 'Only people matching your current search and filters are considered.'
        : 'No filters are set, so everyone is considered. Close this, narrow things down, then come back to fill by criteria.' }),

      el('div.field-row', {}, [
        el('label', { text: 'Take people from' }),
        radio('af-src', 'unassigned', source, `Unassigned only — ${nUnassigned} available`, v => { source = v; }),
        radio('af-src', 'others', source, `Anyone not already in this list — ${nOthers} available`, v => { source = v; }),
      ]),

      el('div.field-row', {}, [
        el('label', { text: 'How many' }),
        radio('af-amt', 'capacity', amount,
          list.capacity ? `Fill up to capacity — room for ${room()} more` : 'Fill up to capacity (no capacity set)',
          v => { amount = v; }, !list.capacity),
        radio('af-amt', 'all', amount, 'All of them', v => { amount = v; }),
        el('label.fval', { style: { fontSize: '13px' } }, [
          el('input', { type: 'radio', name: 'af-amt', checked: amount === 'atmost', onchange: () => { amount = 'atmost'; refresh(); } }),
          el('span', { text: 'At most' }),
          el('input', {
            type: 'number', min: '1', value: limit, placeholder: '10',
            style: { width: '84px' },
            onfocus: () => { if (amount !== 'atmost') { amount = 'atmost'; refresh(); } },
            oninput: e => { limit = e.target.value; updateButton(); },
          }),
        ]),
      ]),

      el('div.field-row', {}, [
        el('label', { text: 'Order' }),
        radio('af-ord', 'current', order, 'Keep the order they are in now', v => { order = v; }),
        radio('af-ord', 'shuffle', order, 'Shuffle — useful for splitting people up fairly', v => { order = v; }),
      ]),
    ];
  }

  function updateButton() {
    const n = toTake();
    go.disabled = n === 0;
    go.textContent = n === 0 ? 'Nobody to add' : `Add ${plural(n, 'person', 'people')}`;
  }

  function refresh() {
    m.setBody(body());
    updateButton();
  }

  const go = el('button.btn.btn-primary', {
    type: 'button',
    onclick: () => {
      const n = toTake();
      if (!n) return;
      const pool = autoFillCandidates(list, source);
      const picked = (order === 'shuffle' ? shuffled(pool) : pool).slice(0, n);
      moveMany(picked.map(p => p.id), list.id);
      m.close();
      toast(`Added ${plural(n, 'person', 'people')} to “${list.name}”. Ctrl+Z undoes it.`, 'ok', 7000);
    },
  });

  const m = openModal({
    title: `Auto-fill “${list.name}”`,
    body: body(),
    foot: [
      el('span.hint', { text: `${here()} in this list now` }),
      el('div.spacer'),
      el('button.btn', { type: 'button', text: 'Cancel', onclick: () => m.close() }),
      go,
    ],
  });
  updateButton();
}

function openColorMenu(anchor, list) {
  const names = ['Slate', 'Blue', 'Green', 'Orange', 'Purple', 'Pink', 'Teal', 'Amber'];
  openPopupMenu(anchor, [
    { header: 'List colour' },
    ...names.map((label, i) => ({
      label, swatch: listColorVar(i), checked: list.color === i,
      onClick: () => commit(() => { getList(list.id).color = i; }),
    })),
  ]);
}

function shiftList(list, delta) {
  commit(() => {
    const i = State.lists.indexOf(list);
    const j = i + delta;
    if (j < 0 || j >= State.lists.length) return false;
    State.lists.splice(j, 0, State.lists.splice(i, 1)[0]);
  });
}

async function setCapacity(list) {
  const v = await promptDialog({
    title: 'List capacity',
    label: 'Target number of people (leave blank for no limit)',
    value: list.capacity ? String(list.capacity) : '',
    placeholder: 'e.g. 12',
  });
  if (v === null) return;
  const n = parseInt(v, 10);
  commit(() => { getList(list.id).capacity = isFinite(n) && n > 0 ? n : null; });
}

async function createList(name) {
  // Only a real string counts as a name. Wiring this straight to an onclick
  // once made every new list "[object PointerEvent]".
  const given = typeof name === 'string' ? name.trim() : '';
  const value = given || await promptDialog({ title: 'New list', label: 'List name', placeholder: 'e.g. Team A, Saturday shift, Group 1', confirmLabel: 'Create' });
  if (!value) return null;
  const id = uid('l');
  commit(() => {
    State.lists.push({ id, name: value, color: State.lists.length % LIST_COLORS, capacity: null, note: '', collapsed: false });
  });
  return id;
}

async function deleteList(list) {
  const n = membersOf(list.id).length;
  const ok = await confirmDialog({
    title: `Delete “${list.name}”?`,
    message: n ? `The ${plural(n, 'person', 'people')} in it will move back to Unassigned. Nobody is deleted.` : 'This list is empty.',
    confirmLabel: 'Delete list', danger: true,
  });
  if (!ok) return;
  commit(() => {
    for (const p of State.people) if (p.list === list.id) p.list = null;
    State.lists = State.lists.filter(l => l.id !== list.id);
    renumber(null);
  });
}

/* ---------- scroll preservation ---------- */
/* Re-rendering the whole board on every change is simple and fast enough,
   but it would otherwise throw away the user's scroll position. */

let scrollMemo = { board: 0, cols: {} };

function rememberScroll() {
  const board = $('.board');
  if (!board) return;
  scrollMemo.board = board.scrollLeft;
  scrollMemo.cols = {};
  $$('.col-body', board).forEach(b => { scrollMemo.cols[b.dataset.drop] = b.scrollTop; });
}

function restoreScroll(board) {
  board.scrollLeft = scrollMemo.board;
  $$('.col-body', board).forEach(b => {
    const y = scrollMemo.cols[b.dataset.drop];
    if (y) b.scrollTop = y;
  });
}

/* ---------- empty state ---------- */

function renderEmptyState(mount) {
  const box = el('div.empty', {}, [
    icon('users', ''),
    el('h2', { text: 'Start by adding people' }),
    el('p', { text: 'Load a spreadsheet of names — any columns you already have become filters you can use when building lists. Or add people one at a time.' }),
    el('div.row', {}, [
      el('button.btn.btn-primary', { type: 'button', onclick: openImportWizard }, [icon('upload'), 'Import from Excel or CSV']),
      el('button.btn', { type: 'button', onclick: () => addPersonTo(null) }, [icon('plus'), 'Add a person']),
      el('button.btn', { type: 'button', onclick: loadSampleData }, ['Try sample data']),
    ]),
  ]);
  mount.replaceChildren(box);
}
