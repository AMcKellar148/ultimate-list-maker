/* ============================================================
   People table, person drawer, field management.
   ============================================================ */

let sortKey = null;
let sortDir = 1;
let tableLimit = 500;      // rows rendered before "show all" — keeps big rosters snappy

function renderPeople(mount) {
  if (!State.people.length) return renderEmptyState(mount);

  let rows = State.people.filter(isVisible);
  if (sortKey) {
    const type = sortKey === '_list' ? 'text' : getField(sortKey)?.type;
    rows = rows.slice().sort((a, b) => sortDir * compareValues(
      sortKey === '_list' ? (getList(a.list)?.name ?? '') : personValue(a, sortKey),
      sortKey === '_list' ? (getList(b.list)?.name ?? '') : personValue(b, sortKey),
      type));
  }

  const truncated = rows.length > tableLimit;
  const visible = truncated ? rows.slice(0, tableLimit) : rows;
  const allChecked = visible.length > 0 && visible.every(p => Selection.has(p.id));

  const th = (label, key, extra = {}) => el('th', {
    ...extra,
    onclick: key ? () => { if (sortKey === key) sortDir *= -1; else { sortKey = key; sortDir = 1; } render(); } : undefined,
  }, [label, key && sortKey === key ? icon(sortDir > 0 ? 'sortUp' : 'sortDown') : null]);

  const head = el('tr', {}, [
    el('th.col-check', {}, [el('input', {
      type: 'checkbox', checked: allChecked, 'aria-label': 'Select all',
      onclick: e => e.stopPropagation(),
      onchange: e => { visible.forEach(p => e.target.checked ? Selection.add(p.id) : Selection.delete(p.id)); render(); },
    })]),
    th('List', '_list'),
    ...State.fields.map(f => th(f.label, f.key)),
    el('th', { style: { width: '38px' } }),
  ]);

  const body = el('tbody');
  for (const p of visible) {
    body.append(el('tr', {
      class: Selection.has(p.id) ? 'is-selected' : '',
      onclick: e => { if (e.target.type !== 'checkbox') openPersonDrawer(p.id); },
    }, [
      el('td.col-check', {}, [el('input', {
        type: 'checkbox', checked: Selection.has(p.id), 'aria-label': 'Select ' + personName(p),
        onclick: e => e.stopPropagation(),
        onchange: e => toggleSelect(p.id, e.target.checked),
      })]),
      el('td', {}, [assignmentBadge(p)]),
      ...State.fields.map(f => el('td', {
        class: f.key === State.nameField ? 'name-cell' : '',
        text: String(personValue(p, f.key) ?? ''),
      })),
      el('td', {}, [el('button.btn.btn-sm.btn-ghost', {
        type: 'button', 'aria-label': 'Options',
        onclick: e => { e.stopPropagation(); openCardMenu(e.currentTarget, p); },
      }, [icon('dots')])]),
    ]));
  }

  body.append(renderAddRow());

  const wrap = el('div.people', {}, [el('table.ptable', {}, [el('thead', {}, [head]), body])]);

  if (truncated) {
    wrap.append(el('div', { style: { padding: '14px', textAlign: 'center' } }, [
      el('span.hint', { text: `Showing ${tableLimit} of ${rows.length} people. ` }),
      el('button.btn.btn-sm', { type: 'button', text: 'Show all', onclick: () => { tableLimit = Infinity; render(); } }),
    ]));
  }
  if (!rows.length) {
    wrap.append(el('div', { style: { padding: '32px', textAlign: 'center' } }, [
      el('p.hint', { text: 'No one matches the current filters.' }),
      el('button.btn.btn-sm', { type: 'button', text: 'Clear filters', onclick: () => { clearFilters(); render(); } }),
    ]));
  }
  mount.replaceChildren(wrap);

  if (focusAddRow) {
    focusAddRow = false;
    const input = wrap.querySelector('.add-row .add-name');
    if (input) { input.focus(); input.scrollIntoView({ block: 'nearest' }); }
  }
}

/* The last row of the table is always an empty one, laid out exactly like the
   rows above it: a box per column, so you can Tab across and fill in as much
   as you know before pressing Enter. Focus returns to the name box afterwards
   so a whole group can be typed in without reaching for the mouse. */
let focusAddRow = false;
let addRowList = '';          // remembered, since people are usually added in batches

function renderAddRow() {
  // The remembered list may have been deleted, or belong to a workspace we
  // have since switched away from.
  if (addRowList && !getList(addRowList)) addRowList = '';

  const inputs = new Map();

  const submit = () => {
    const data = {};
    for (const [key, input] of inputs) {
      const v = input.value.trim();
      if (v) data[key] = v;
    }
    if (!String(data[State.nameField] ?? '').trim()) {
      inputs.get(State.nameField)?.focus();     // a nameless person helps nobody
      return;
    }
    addPersonFromRow(data, addRowList || null);
  };

  const onKey = e => {
    if (e.key === 'Enter') { e.preventDefault(); submit(); }
    if (e.key === 'Escape') {
      e.preventDefault();
      inputs.forEach(i => { i.value = ''; });
      inputs.get(State.nameField)?.focus();
    }
  };

  const listSelect = el('select.add-list', {
    'aria-label': 'List for the new person',
    onclick: e => e.stopPropagation(),
    onkeydown: onKey,
    onchange: e => { addRowList = e.target.value; },
  }, [
    el('option', { value: '', text: 'Unassigned', selected: !addRowList }),
    ...State.lists.map(l => el('option', { value: l.id, text: l.name, selected: addRowList === l.id })),
  ]);

  const fieldCell = f => {
    const isName = f.key === State.nameField;
    const input = el('input' + (isName ? '.add-name' : ''), {
      type: 'text',
      placeholder: isName ? `Add a person — ${f.label}` : f.label,
      'aria-label': `${f.label} for the new person`,
      onclick: e => e.stopPropagation(),
      onkeydown: onKey,
    });
    inputs.set(f.key, input);
    return el('td', {}, [input]);
  };

  return el('tr.add-row', {
    onclick: e => { if (e.target.tagName !== 'INPUT' && e.target.tagName !== 'SELECT') inputs.get(State.nameField)?.focus(); },
  }, [
    el('td.col-check', {}, [icon('plus', 'ico add-row-icon')]),
    el('td', {}, [listSelect]),
    ...State.fields.map(fieldCell),
    el('td', {}, [el('span.hint', { text: 'Enter' })]),
  ]);
}

function addPersonFromRow(data, listId) {
  const id = uid('p');
  commit(() => {
    State.people.push({
      id, data,
      list: listId, pos: membersOf(listId).length, note: '',
    });
  }, { silent: true });

  focusAddRow = true;
  render();

  // With filters on, a new person can vanish the moment they are created.
  const added = getPerson(id);
  if (added && !isVisible(added)) {
    toast(`Added ${personName(added)}, but the current filters hide them.`, '', 6000, {
      label: 'Clear filters',
      run: () => { clearFilters(); $('#search').value = ''; render(); },
    });
  }
}

function assignmentBadge(p) {
  const list = getList(p.list);
  if (!list) return el('span.badge', { text: 'Unassigned', style: { opacity: '.7' } });
  return el('span.badge', {
    style: { color: listColorVar(list.color), borderColor: listColorVar(list.color), background: listTintVar(list.color) },
  }, [el('span.dot'), list.name]);
}

/* ---------- person drawer ---------- */

let drawerPersonId = null;

function openPersonDrawer(id) {
  const p = getPerson(id);
  if (!p) return;
  drawerPersonId = id;

  const drawer = $('#drawer');
  const body = el('div.drawer-body');

  // Assignment first — it is the thing the coordinator changes most.
  const listSelect = el('select', {
    onchange: e => { commit(() => { getPerson(id).list = e.target.value || null; renumber(e.target.value || null); }, { silent: true }); render(); },
  }, [
    el('option', { value: '', text: 'Unassigned', selected: !p.list }),
    ...State.lists.map(l => el('option', { value: l.id, text: l.name, selected: p.list === l.id })),
  ]);
  body.append(el('div.field-row', {}, [el('label', { text: 'List' }), listSelect]));

  for (const f of State.fields) {
    const input = el('input', {
      type: f.type === 'number' ? 'text' : (f.type === 'date' ? 'text' : 'text'),
      value: String(personValue(p, f.key) ?? ''),
      placeholder: f.type === 'date' ? 'YYYY-MM-DD' : '',
      onchange: e => commit(() => {
        const person = getPerson(id);
        const v = e.target.value.trim();
        if (v) person.data[f.key] = v; else delete person.data[f.key];
      }, { silent: true }),
    });
    body.append(el('div.field-row', {}, [
      el('label', {}, [f.label, f.key === State.nameField ? el('span.hint', { text: '  · card title', style: { fontWeight: '400' } }) : null]),
      input,
    ]));
  }

  const note = el('textarea', {
    rows: 3, placeholder: 'Notes about this person…', value: p.note || '',
    onchange: e => commit(() => { getPerson(id).note = e.target.value; }, { silent: true }),
  });
  body.append(el('div.field-row', {}, [el('label', { text: 'Notes' }), note]));

  drawer.replaceChildren(
    el('div.drawer-head', {}, [
      el('h3', { text: personName(p) }),
      el('button.modal-x', { type: 'button', 'aria-label': 'Close', onclick: closeDrawer }, [icon('x')]),
    ]),
    body,
    el('div.drawer-foot', {}, [
      el('button.btn', { type: 'button', onclick: () => openFieldManager() }, [icon('edit'), 'Fields']),
      el('div.spacer', { style: { flex: '1' } }),
      el('button.btn.btn-danger', { type: 'button', onclick: async () => {
        const ok = await confirmDialog({ title: `Delete ${personName(p)}?`, message: 'This removes them from the workspace. Ctrl+Z undoes it.', confirmLabel: 'Delete', danger: true });
        if (!ok) return;
        closeDrawer();
        commit(() => { State.people = State.people.filter(x => x.id !== id); Selection.delete(id); });
      } }, [icon('trash'), 'Delete']),
    ]),
  );
  drawer.hidden = false;
  $('#scrim').hidden = false;
  $('#scrim').onclick = closeDrawer;
  setTimeout(() => body.querySelector('select,input')?.focus(), 30);
}

function closeDrawer() {
  drawerPersonId = null;
  $('#drawer').hidden = true;
  $('#scrim').hidden = true;
  render();
}

function addPersonTo(listId) {
  const id = uid('p');
  commit(() => {
    State.people.push({ id, data: {}, list: listId || null, pos: membersOf(listId || null).length, note: '' });
  });
  openPersonDrawer(id);
}

/* ---------- field manager ---------- */

function openFieldManager() {
  const rebuild = () => {
    const rows = State.fields.map(f => {
      const isName = State.nameField === f.key;
      return el('tr', {}, [
        el('td', {}, [el('input', {
          type: 'text', value: f.label,
          onchange: e => commit(() => { getField(f.key).label = e.target.value.trim() || f.key; }, { silent: true }),
        })]),
        el('td', {}, [el('select', {
          onchange: e => commit(() => { getField(f.key).type = e.target.value; }, { silent: true }),
        }, ['text', 'number', 'date'].map(t => el('option', { value: t, text: t, selected: f.type === t })))]),
        el('td', { style: { textAlign: 'center' } }, [el('input', {
          type: 'radio', name: 'namefield', checked: isName, title: 'Use as card title',
          onchange: () => { commit(() => { State.nameField = f.key; }); m.setBody(rebuild()); },
        })]),
        el('td', { style: { textAlign: 'center' } }, [el('input', {
          type: 'radio', name: 'subfield', checked: State.subField === f.key, title: 'Use as card subtitle',
          onchange: () => { commit(() => { State.subField = f.key; }); m.setBody(rebuild()); },
        })]),
        el('td', { style: { textAlign: 'center' } }, [el('input', {
          type: 'checkbox', checked: State.tagFields.includes(f.key), title: 'Show as a chip on cards',
          onchange: e => commit(() => {
            State.tagFields = e.target.checked
              ? [...State.tagFields, f.key]
              : State.tagFields.filter(k => k !== f.key);
          }),
        })]),
        el('td', {}, [el('button.btn.btn-sm.btn-ghost.btn-danger', {
          type: 'button', 'aria-label': 'Delete field', disabled: State.fields.length < 2 || isName,
          title: isName ? 'The card-title field cannot be deleted' : 'Delete field',
          onclick: async () => {
            const ok = await confirmDialog({ title: `Delete the “${f.label}” field?`, message: 'Its values will be removed from every person.', confirmLabel: 'Delete field', danger: true });
            if (!ok) return;
            commit(() => {
              State.fields = State.fields.filter(x => x.key !== f.key);
              State.tagFields = State.tagFields.filter(k => k !== f.key);
              if (State.subField === f.key) State.subField = null;
              for (const p of State.people) delete p.data[f.key];
              delete Filters.fields[f.key];
            });
            m.setBody(rebuild());
          },
        }, [icon('trash')])]),
      ]);
    });

    const table = el('table.ptable', { style: { fontSize: '13px' } }, [
      el('thead', {}, [el('tr', {}, [
        el('th', { text: 'Field' }), el('th', { text: 'Type', style: { width: '110px' } }),
        el('th', { text: 'Title', style: { width: '54px' }, title: 'Shown as the card title' }),
        el('th', { text: 'Subtitle', style: { width: '66px' }, title: 'Shown under the title' }),
        el('th', { text: 'Chip', style: { width: '54px' }, title: 'Shown as a small chip on the card' }),
        el('th', { style: { width: '44px' } }),
      ])]),
      el('tbody', {}, rows),
    ]);

    return [
      table,
      el('div', { style: { marginTop: '14px', display: 'flex', gap: '8px', alignItems: 'center' } }, [
        el('button.btn.btn-sm', { type: 'button', onclick: async () => {
          const label = await promptDialog({ title: 'New field', label: 'Field name', placeholder: 'e.g. Department, Phone, Availability', confirmLabel: 'Add' });
          if (!label) return;
          commit(() => {
            const taken = new Set(State.fields.map(f => f.key));
            State.fields.push({ key: makeFieldKey(label, taken), label, type: 'text' });
          });
          m.setBody(rebuild());
        } }, [icon('plus'), 'Add field']),
        el('span.hint', { text: 'Chips appear on the small cards on the board.' }),
      ]),
    ];
  };

  const m = openModal({
    title: 'Fields',
    wide: true,
    body: rebuild(),
    foot: [el('div.spacer'), el('button.btn.btn-primary', { type: 'button', text: 'Done', onclick: () => m.close() })],
    onClose: () => { if (drawerPersonId) openPersonDrawer(drawerPersonId); else render(); },
  });
}
