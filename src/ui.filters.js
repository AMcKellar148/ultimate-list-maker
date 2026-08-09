/* ============================================================
   Filter panel + active-filter chips.
   Each field picks its own control: a checkbox list for fields
   with a manageable number of distinct values, a range for
   numbers, a contains-box for free text.
   ============================================================ */

const MAX_CHECKBOX_VALUES = 60;

function renderFilterPanel() {
  const panel = $('#filterPanel');
  if (panel.hidden) return;

  const groups = [renderAssignmentFilter()];

  for (const f of State.fields) {
    const values = distinctValues(f.key);
    const nonBlank = values.filter(v => v.value !== BLANK);
    if (!nonBlank.length) continue;                       // column is entirely empty — nothing to filter on

    if (f.type === 'number' && nonBlank.length > MAX_CHECKBOX_VALUES) groups.push(renderRangeFilter(f));
    else if (values.length > MAX_CHECKBOX_VALUES) groups.push(renderContainsFilter(f, nonBlank.length));
    else groups.push(renderValuesFilter(f, values));
  }

  const foot = el('div.panel-foot', {}, [
    el('span.hint', { text: 'People who don’t match are hidden. Column counts show how many of each list you’re seeing.' }),
    el('div', { style: { flex: '1' } }),
    el('button.btn.btn-sm', { type: 'button', text: 'Clear all filters', disabled: !activeFilterCount() && !Filters.q, onclick: () => { clearFilters(); $('#search').value = ''; render(); } }),
  ]);

  panel.replaceChildren(...groups, foot);
}

function group(label, children, onClear) {
  return el('div.filter-group', {}, [
    el('label', {}, [
      el('span', { text: label }),
      onClear && el('button.clear-one', { type: 'button', text: 'clear', onclick: onClear }),
    ]),
    ...[].concat(children),
  ]);
}

function renderAssignmentFilter() {
  const opts = [
    { value: 'any', label: 'Anyone' },
    { value: 'unassigned', label: `Unassigned (${stats().unassigned})` },
    { value: 'assigned', label: `Assigned (${stats().assigned})` },
    ...State.lists.map(l => ({ value: l.id, label: `In: ${l.name} (${membersOf(l.id).length})` })),
  ];
  const select = el('select', {
    onchange: e => { Filters.assign = e.target.value; render(); },
  }, opts.map(o => el('option', { value: o.value, text: o.label, selected: Filters.assign === o.value })));

  return group('Assignment', select, Filters.assign !== 'any' ? () => { Filters.assign = 'any'; render(); } : null);
}

function renderValuesFilter(field, values) {
  const cur = Filters.fields[field.key]?.values || [];
  const box = el('div.fvals');

  for (const { value, count } of values) {
    const isBlank = value === BLANK;
    box.append(el('label.fval', {}, [
      el('input', {
        type: 'checkbox', checked: cur.includes(value),
        onchange: e => {
          const set = new Set(Filters.fields[field.key]?.values || []);
          e.target.checked ? set.add(value) : set.delete(value);
          Filters.fields[field.key] = { values: Array.from(set) };
          render();
        },
      }),
      el('span', { text: isBlank ? '(blank)' : value, title: isBlank ? 'No value' : value, style: isBlank ? { fontStyle: 'italic', color: 'var(--faint)' } : {} }),
      el('em', { text: String(count) }),
    ]));
  }

  return group(field.label, box, cur.length ? () => { delete Filters.fields[field.key]; render(); } : null);
}

function renderRangeFilter(field) {
  const f = Filters.fields[field.key] || {};
  const mk = which => el('input', {
    type: 'number', value: f[which] ?? '', placeholder: which === 'min' ? 'Min' : 'Max',
    oninput: e => {
      Filters.fields[field.key] = { ...(Filters.fields[field.key] || {}), [which]: e.target.value };
      scheduleFilterRender();
    },
  });
  return group(field.label, el('div.frange', {}, [mk('min'), el('span.hint', { text: 'to' }), mk('max')]),
    isFilterActive(f) ? () => { delete Filters.fields[field.key]; render(); } : null);
}

function renderContainsFilter(field, distinct) {
  const f = Filters.fields[field.key] || {};
  const input = el('input', {
    type: 'search', value: f.contains ?? '', placeholder: `Contains… (${distinct} distinct)`,
    oninput: e => { Filters.fields[field.key] = { contains: e.target.value }; scheduleFilterRender(); },
  });
  return group(field.label, input, isFilterActive(f) ? () => { delete Filters.fields[field.key]; render(); } : null);
}

/* Typing in a filter box shouldn't rebuild the panel under the cursor on every
   keystroke, so redraw the board now and the panel only once typing settles. */
let filterRenderTimer = null;
function scheduleFilterRender() {
  renderView();
  renderChips();
  clearTimeout(filterRenderTimer);
  filterRenderTimer = setTimeout(renderFilterPanel, 600);
}

/* ---------- chips ---------- */

function renderChips() {
  const wrap = $('#filterChips');
  const chips = [];

  const chip = (label, value, onRemove) => el('span.chip', {}, [
    el('b', { text: label + ': ' }), el('span', { text: value }),
    el('button', { type: 'button', 'aria-label': `Remove ${label} filter`, onclick: onRemove }, [icon('x')]),
  ]);

  if (Filters.assign !== 'any') {
    const label = Filters.assign === 'unassigned' ? 'Unassigned'
      : Filters.assign === 'assigned' ? 'Assigned'
      : (getList(Filters.assign)?.name ?? '—');
    chips.push(chip('Assignment', label, () => { Filters.assign = 'any'; render(); }));
  }

  for (const key in Filters.fields) {
    const f = Filters.fields[key];
    if (!isFilterActive(f)) continue;
    let value;
    if (f.values) value = f.values.length > 2 ? `${f.values.length} selected` : f.values.map(v => v === BLANK ? '(blank)' : v).join(', ');
    else if (f.contains) value = `“${f.contains}”`;
    else value = `${f.min ?? '…'} – ${f.max ?? '…'}`;
    chips.push(chip(fieldLabel(key), value, () => { delete Filters.fields[key]; render(); }));
  }

  wrap.replaceChildren(...chips);

  const n = activeFilterCount();
  const badge = $('#filterCount');
  badge.hidden = !n;
  badge.textContent = String(n);
}
