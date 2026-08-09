/* ============================================================
   Getting a board built quickly:

     openListSetup()  — create several lists at once, from a saved set,
                        from a column in the roster, or typed by hand,
                        with capacities filled in as you go
     openFillAll()    — fill every list in one pass, with the leftovers
                        going wherever you say

   Between them the aim is a full board in a click or two, rather than
   naming lists one dialog at a time.
   ============================================================ */

const LIST_SETS_KEY = 'ulm.listsets.v1';
const MAX_SET_LISTS = 40;          // a column with more distinct values isn't a set of lists

/* ---------- saved sets (shared across workspaces) ---------- */

function loadListSets() {
  try {
    const raw = localStorage.getItem(LIST_SETS_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
}

function saveListSets(sets) {
  try { localStorage.setItem(LIST_SETS_KEY, JSON.stringify(sets)); } catch { /* full */ }
}

function rememberListSet(name, rows) {
  const sets = loadListSets().filter(s => s.name.toLowerCase() !== name.toLowerCase());
  sets.unshift({
    id: uid('set'),
    name,
    lists: rows.map(r => ({ name: r.name, capacity: r.capacity })),
  });
  saveListSets(sets.slice(0, 20));
}

/** Columns whose values would make a sensible set of lists. */
function listSuggestionsFromData() {
  return State.fields
    .filter(f => f.key !== State.nameField)
    .map(f => ({ field: f, values: distinctValues(f.key).filter(v => v.value !== BLANK) }))
    .filter(x => x.values.length >= 2 && x.values.length <= MAX_SET_LISTS)
    .map(x => ({
      label: `One list per ${x.field.label}`,
      detail: `${x.values.length} lists — ${x.values.slice(0, 3).map(v => v.value).join(', ')}${x.values.length > 3 ? '…' : ''}`,
      rows: x.values.map(v => ({ name: String(v.value), capacity: '' })),
    }));
}

/* ---------- the list setup dialog ---------- */

function openListSetup() {
  const existing = State.lists.length;
  let rows = existing ? [] : [{ name: '', capacity: '' }];
  let saveAs = '';

  const body = () => {
    const sets = loadListSets();
    const suggestions = listSuggestionsFromData();

    const startFrom = [];

    if (sets.length) {
      startFrom.push(el('div.setup-group', {}, [
        el('label', { text: 'Your saved sets' }),
        el('div.setup-chips', {}, sets.map(s => el('button.btn.btn-sm', {
          type: 'button',
          onclick: () => { rows = s.lists.map(l => ({ name: l.name, capacity: l.capacity ?? '' })); redraw(); },
        }, [
          el('span', { text: `${s.name} (${s.lists.length})` }),
          el('span.set-x', {
            role: 'button', title: 'Forget this set', text: '×',
            onclick: e => {
              e.stopPropagation();
              saveListSets(loadListSets().filter(x => x.id !== s.id));
              redraw();
            },
          }),
        ]))),
      ]));
    }

    if (suggestions.length) {
      startFrom.push(el('div.setup-group', {}, [
        el('label', { text: 'From the roster' }),
        el('div.setup-chips', {}, suggestions.map(s => el('button.btn.btn-sm', {
          type: 'button', title: s.detail,
          text: `${s.label} (${s.rows.length})`,
          onclick: () => { rows = s.rows.map(r => ({ ...r })); redraw(); },
        }))),
      ]));
    }

    /* the editable rows */
    const grid = el('div.setup-rows');
    grid.append(
      el('div.setup-head', { text: 'List name' }),
      el('div.setup-head', { text: 'Capacity' }),
      el('div'),
    );

    rows.forEach((row, i) => {
      grid.append(
        el('input', {
          type: 'text', value: row.name, placeholder: 'e.g. Saturday team',
          oninput: e => { row.name = e.target.value; updateButton(); },
          onkeydown: e => {
            if (e.key !== 'Enter') return;
            e.preventDefault();
            if (i === rows.length - 1) { rows.push({ name: '', capacity: '' }); redraw(true); }
            else grid.querySelectorAll('input[type=text]')[i + 1]?.focus();
          },
        }),
        el('input', {
          type: 'number', min: '1', value: row.capacity, placeholder: 'any',
          oninput: e => { row.capacity = e.target.value; },
        }),
        el('button.btn.btn-sm.btn-ghost.btn-danger', {
          type: 'button', 'aria-label': 'Remove this list',
          onclick: () => { rows.splice(i, 1); if (!rows.length) rows.push({ name: '', capacity: '' }); redraw(); },
        }, [icon('trash')]),
      );
    });

    const saveRow = el('div.field-row', { style: { marginTop: '14px', marginBottom: 0 } }, [
      el('label.fval', { style: { fontSize: '13px', fontWeight: '500', color: 'var(--text)', margin: 0 } }, [
        el('input', {
          type: 'checkbox', checked: !!saveAs,
          onchange: e => { saveAs = e.target.checked ? (saveAs || suggestSetName()) : ''; redraw(); },
        }),
        el('span', { text: 'Save these as a set I can reuse' }),
      ]),
      saveAs !== '' && el('input', {
        type: 'text', value: saveAs, placeholder: 'Name for this set',
        style: { marginTop: '8px' },
        oninput: e => { saveAs = e.target.value; },
      }),
    ]);

    return [
      existing
        ? el('p.hint', { style: { marginTop: 0 }, text: `You already have ${plural(existing, 'list')}. Anything you add here joins them.` })
        : el('p.hint', { style: { marginTop: 0 }, text: 'Name the groups you need. Capacity is optional — it just warns you when a list is over.' }),
      ...startFrom,
      grid,
      el('button.btn.btn-sm', { type: 'button', style: { marginTop: '10px' },
        onclick: () => { rows.push({ name: '', capacity: '' }); redraw(true); } }, [icon('plus'), 'Add another']),
      saveRow,
    ];
  };

  const suggestSetName = () => {
    const named = rows.filter(r => r.name.trim());
    return named.length ? `${named.length} lists` : 'My lists';
  };

  const named = () => rows.map(r => ({ name: r.name.trim(), capacity: parseInt(r.capacity, 10) }))
    .filter(r => r.name)
    .map(r => ({ name: r.name, capacity: Number.isFinite(r.capacity) && r.capacity > 0 ? r.capacity : null }));

  const create = el('button.btn.btn-primary', {
    type: 'button',
    onclick: () => {
      const list = named();
      if (!list.length) return;
      commit(() => {
        let colour = State.lists.length;
        for (const l of list) {
          State.lists.push({
            id: uid('l'), name: l.name, color: (colour++) % LIST_COLORS,
            capacity: l.capacity, note: '', collapsed: false,
          });
        }
      });
      if (saveAs.trim()) rememberListSet(saveAs.trim(), list);
      m.close();
      toast(`Created ${plural(list.length, 'list')}.`, 'ok');
    },
  });

  function updateButton() {
    const n = named().length;
    create.disabled = n === 0;
    create.textContent = n ? `Create ${plural(n, 'list')}` : 'Name at least one list';
  }

  function redraw(focusLast) {
    m.setBody(body());
    updateButton();
    if (focusLast) {
      const boxes = m.root.querySelectorAll('.setup-rows input[type=text]');
      boxes[boxes.length - 1]?.focus();
    }
  }

  const m = openModal({
    title: existing ? 'Add lists' : 'Set up your lists',
    wide: true,
    body: body(),
    foot: [
      el('div.spacer'),
      el('button.btn', { type: 'button', text: 'Cancel', onclick: () => m.close() }),
      create,
    ],
  });
  updateButton();
}

/* ---------- fill every list at once ---------- */

function openFillAll() {
  if (!State.lists.length) {
    toast('Set up some lists first.', 'error');
    return openListSetup();
  }

  let source = 'unassigned';
  let order = 'current';
  let leftovers = '';                       // '' = leave in Unassigned
  const caps = new Map(State.lists.map(l => [l.id, l.capacity ?? '']));

  /** Everyone this run is allowed to move. "Everyone" empties the board first,
   *  so capacities mean the whole list rather than "however many more". People
   *  the filters exclude are never touched. */
  const movable = () => State.people.filter(p =>
    matchesPerson(p) && (source === 'unassigned' ? !p.list : true));

  /** Who would go where, without changing anything yet. */
  function plan() {
    const reshuffle = source === 'everyone';
    const available = movable();
    let remaining = available.length;
    const per = [];

    for (const l of State.lists) {
      const raw = parseInt(caps.get(l.id), 10);
      const cap = Number.isFinite(raw) && raw > 0 ? raw : null;
      // On a reshuffle only the people we can't move stay behind.
      const here = reshuffle
        ? membersOf(l.id).filter(p => !matchesPerson(p)).length
        : membersOf(l.id).length;
      const room = cap ? Math.max(0, cap - here) : 0;
      const take = Math.min(room, remaining);
      remaining -= take;
      per.push({ list: l, here, cap, take });
    }
    return { per, total: available.length, remaining };
  }

  const radio = (name, value, current, label, onPick) =>
    el('label.fval', { style: { fontSize: '13px', fontWeight: '500', color: 'var(--text)' } }, [
      el('input', { type: 'radio', name, checked: value === current, onchange: () => { onPick(value); redraw(); } }),
      el('span', { text: label }),
    ]);

  function body() {
    const { per, total, remaining } = plan();

    const grid = el('div.fill-rows');
    grid.append(
      el('div.setup-head', { text: 'List' }),
      el('div.setup-head', { text: 'Now' }),
      el('div.setup-head', { text: 'Capacity' }),
      el('div.setup-head', { text: 'Will add' }),
    );

    for (const row of per) {
      grid.append(
        el('div.fill-name', { text: row.list.name, style: { color: listColorVar(row.list.color) } }),
        el('div.fill-num', { text: String(row.here) }),
        el('input', {
          type: 'number', min: '0', value: caps.get(row.list.id), placeholder: 'any',
          'aria-label': `Capacity for ${row.list.name}`,
          oninput: e => { caps.set(row.list.id, e.target.value); redraw(); },
        }),
        el('div.fill-num', { text: row.take ? '+' + row.take : (row.cap ? 'full' : '—'), style: row.take ? { color: 'var(--ok)', fontWeight: '700' } : {} }),
      );
    }

    const leftoverSelect = el('select', {
      onchange: e => { leftovers = e.target.value; redraw(); },
    }, [
      el('option', { value: '', text: 'Leave them in Unassigned', selected: !leftovers }),
      ...State.lists.map(l => el('option', { value: l.id, text: `Put them all in ${l.name}`, selected: leftovers === l.id })),
    ]);

    return [
      el('p.hint', { style: { marginTop: 0 }, text: 'Lists with a capacity are filled up to it, in the order they appear on the board. Set a capacity here and it sticks.' }),
      grid,
      el('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(210px,1fr))', gap: '14px', marginTop: '18px', paddingTop: '16px', borderTop: '1px solid var(--border)' } }, [
        el('div', {}, [
          el('label', { text: 'Take from' }),
          radio('fa-src', 'unassigned', source, `Unassigned only (${State.people.filter(p => !p.list && matchesPerson(p)).length})`, v => { source = v; }),
          radio('fa-src', 'everyone', source, 'Everyone, reshuffling the board', v => { source = v; }),
        ]),
        el('div', {}, [
          el('label', { text: 'Order' }),
          radio('fa-ord', 'current', order, 'Keep the current order', v => { order = v; }),
          radio('fa-ord', 'shuffle', order, 'Shuffle', v => { order = v; }),
        ]),
        el('div', {}, [
          el('label', { text: 'Anyone left over' }),
          leftoverSelect,
        ]),
      ]),
      el('p', { style: { marginTop: '16px', marginBottom: 0, fontWeight: '600' },
        text: remaining
          ? `${total - remaining} of ${total} will be placed — ${remaining} left over.`
          : `All ${total} will be placed.` }),
    ];
  }

  const go = el('button.btn.btn-primary', {
    type: 'button',
    onclick: () => {
      const { per, remaining } = plan();
      const taken = per.reduce((n, r) => n + r.take, 0);
      if (!taken && !(remaining && leftovers)) return;

      const people = movable();
      const queue = order === 'shuffle' ? shuffled(people) : people.slice();

      commit(() => {
        for (const [id, v] of caps) {
          const n = parseInt(v, 10);
          const l = getList(id);
          if (l) l.capacity = Number.isFinite(n) && n > 0 ? n : null;
        }
        if (source === 'everyone') for (const p of queue) p.list = null;

        let i = 0;
        for (const l of State.lists) {
          const cap = l.capacity;
          if (!cap) continue;
          let room = Math.max(0, cap - membersOf(l.id).length);
          while (room-- > 0 && i < queue.length) {
            const p = queue[i++];
            p.list = l.id;
          }
          renumber(l.id);
        }
        if (leftovers) {
          for (; i < queue.length; i++) queue[i].list = leftovers;
          renumber(leftovers);
        }
        renumber(null);
      });

      m.close();
      toast(`Filled ${plural(State.lists.length, 'list')}. Ctrl+Z undoes the whole thing.`, 'ok', 8000);
    },
  });

  function updateButton() {
    const { per, remaining } = plan();
    const taken = per.reduce((n, r) => n + r.take, 0) + (leftovers ? remaining : 0);
    go.disabled = taken === 0;
    go.textContent = taken ? `Place ${plural(taken, 'person', 'people')}` : 'Nothing to place';
  }

  function redraw() {
    m.setBody(body());
    updateButton();
  }

  const m = openModal({
    title: 'Fill every list',
    wide: true,
    body: body(),
    foot: [
      el('div.spacer'),
      el('button.btn', { type: 'button', text: 'Cancel', onclick: () => m.close() }),
      go,
    ],
  });
  updateButton();
}
