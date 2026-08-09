/* ============================================================
   Import wizard: pick a source, confirm the header row, map
   columns onto fields, handle duplicates, import.
   ============================================================ */

let W = null;      // wizard working state
let wizardModal = null;

function openImportWizard() {
  W = { sheets: null, sheetIndex: 0, headerRow: 0, mapping: [], dedupeKey: '', dedupeMode: 'skip', targetList: '' };
  wizardModal = openModal({ title: 'Import people', wide: true, onClose: () => { W = null; wizardModal = null; } });
  stepSource();
}

function wizFoot(left, right) {
  wizardModal.setFoot([...[].concat(left || []), el('div.spacer'), ...[].concat(right || [])]);
}

/* ---------- step 1: source ---------- */

function stepSource() {
  wizardModal.setTitle('Import people');

  const fileInput = el('input', {
    type: 'file', accept: '.xlsx,.xlsm,.csv,.tsv,.txt', style: { display: 'none' },
    onchange: e => { const f = e.target.files[0]; if (f) loadFile(f); },
  });

  const zone = el('div.dropzone', {
    role: 'button', tabindex: '0',
    onclick: () => fileInput.click(),
    onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } },
    ondragover: e => { e.preventDefault(); zone.classList.add('is-over'); },
    ondragleave: () => zone.classList.remove('is-over'),
    ondrop: e => {
      e.preventDefault(); zone.classList.remove('is-over');
      const f = e.dataTransfer.files[0];
      if (f) loadFile(f);
    },
  }, [
    icon('upload', ''),
    el('h3', { text: 'Drop a spreadsheet here' }),
    el('p', { text: 'or click to browse — .xlsx, .csv or .tsv' }),
    fileInput,
  ]);

  const paste = el('textarea', {
    rows: 5, placeholder: '…or copy cells straight out of Excel and paste them here',
    style: { fontFamily: 'ui-monospace, Menlo, Consolas, monospace', fontSize: '12px' },
  });

  wizardModal.setBody([
    zone,
    el('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', margin: '18px 0 10px' } }, [
      el('div', { style: { height: '1px', background: 'var(--border)', flex: '1' } }),
      el('span.hint', { text: 'or paste' }),
      el('div', { style: { height: '1px', background: 'var(--border)', flex: '1' } }),
    ]),
    paste,
  ]);

  wizFoot(null, [
    el('button.btn', { type: 'button', text: 'Cancel', onclick: () => wizardModal.close() }),
    el('button.btn.btn-primary', { type: 'button', text: 'Use pasted text', onclick: () => {
      const text = paste.value.trim();
      if (!text) return toast('Paste some rows first.', 'error');
      const rows = parseDelimited(text);
      if (!rows.length) return toast('Could not read those rows.', 'error');
      W.sheets = [{ name: 'Pasted', rows }];
      stepPreview();
    } }),
  ]);
}

async function loadFile(file) {
  const busy = toast(`Reading ${file.name}…`, '', 0);
  try {
    const sheets = await readTabularFile(file);
    busy.remove();
    const useful = sheets.filter(s => s.rows.length);
    if (!useful.length) return toast('That file has no rows in it.', 'error');
    W.sheets = useful;
    W.sourceName = file.name;
    stepPreview();
  } catch (err) {
    busy.remove();
    toast(err.message || 'Could not read that file.', 'error', 11000);
  }
}

/* ---------- step 2: preview + header row ---------- */

function currentRows() { return W.sheets[W.sheetIndex].rows; }

function stepPreview() {
  wizardModal.setTitle('Check the columns');
  const rows = currentRows();
  const preview = rows.slice(0, 12);
  const width = rows.reduce((m, r) => Math.max(m, r.length), 0);

  const table = el('table.preview', {}, [
    el('thead', {}, [el('tr', {}, [el('th', { text: '' }), ...Array.from({ length: width }, (_, i) => el('th', { text: indexToCol(i) }))])]),
    el('tbody', {}, preview.map((r, i) => el('tr', {
      class: i === W.headerRow ? 'is-header' : '',
      style: { cursor: 'pointer' },
      title: 'Click to use this row as the header',
      onclick: () => { W.headerRow = i; stepPreview(); },
    }, [
      el('th', { text: String(i + 1) }),
      ...Array.from({ length: width }, (_, c) => el('td', { text: r[c] ?? '' })),
    ]))),
  ]);

  const controls = el('div', { style: { display: 'flex', gap: '14px', alignItems: 'flex-end', marginBottom: '12px', flexWrap: 'wrap' } });

  if (W.sheets.length > 1) {
    controls.append(el('div', { style: { minWidth: '190px' } }, [
      el('label', { text: 'Worksheet' }),
      el('select', { onchange: e => { W.sheetIndex = +e.target.value; W.headerRow = 0; stepPreview(); } },
        W.sheets.map((s, i) => el('option', { value: i, text: `${s.name} (${s.rows.length} rows)`, selected: i === W.sheetIndex }))),
    ]));
  }

  controls.append(el('div', { style: { minWidth: '190px' } }, [
    el('label', { text: 'Header row' }),
    el('select', { onchange: e => { W.headerRow = +e.target.value; stepPreview(); } }, [
      ...preview.map((r, i) => el('option', { value: i, text: `Row ${i + 1}: ${r.filter(Boolean).slice(0, 3).join(', ').slice(0, 46) || '(blank)'}`, selected: i === W.headerRow })),
      el('option', { value: -1, text: 'No header row — data starts at row 1', selected: W.headerRow === -1 }),
    ]),
  ]));

  controls.append(el('span.hint', { text: `${Math.max(0, rows.length - (W.headerRow + 1))} data rows · ${width} columns`, style: { paddingBottom: '7px' } }));

  wizardModal.setBody([controls, el('div.preview-wrap', {}, [table]), el('p.hint', { text: 'Click a row in the table to mark it as the header.', style: { marginTop: '10px' } })]);
  wizFoot(
    el('span.steps', {}, ['Step ', el('b', { text: '2' }), ' of 3']),
    [
      el('button.btn', { type: 'button', text: 'Back', onclick: stepSource }),
      el('button.btn.btn-primary', { type: 'button', text: 'Next: match columns', onclick: stepMapping }),
    ],
  );
}

/* ---------- step 3: column mapping ---------- */

function headerLabels() {
  const rows = currentRows();
  const width = rows.reduce((m, r) => Math.max(m, r.length), 0);
  if (W.headerRow < 0) return Array.from({ length: width }, (_, i) => `Column ${indexToCol(i)}`);
  const head = rows[W.headerRow] || [];
  return Array.from({ length: width }, (_, i) => (head[i] || '').trim() || `Column ${indexToCol(i)}`);
}

function dataRows() {
  return currentRows().slice(W.headerRow + 1).filter(r => r.some(v => String(v).trim() !== ''));
}

function buildDefaultMapping() {
  const labels = headerLabels();
  const byLabel = new Map(State.fields.map(f => [f.label.toLowerCase().trim(), f.key]));
  const usedKeys = new Set();

  W.mapping = labels.map((label, i) => {
    const existing = byLabel.get(label.toLowerCase().trim());
    if (existing && !usedKeys.has(existing)) { usedKeys.add(existing); return { src: i, mode: 'existing', fieldKey: existing, label }; }
    return { src: i, mode: 'new', label };
  });

  const rows = dataRows();

  // Rosters very often split the name over two columns. Spot that first, so
  // cards read "Ada Lovelace" rather than just "Ada".
  const firstIdx = labels.findIndex(l => /\b(first|given)\b/i.test(l));
  const lastIdx  = labels.findIndex(l => /\b(last|surname|family)\b/i.test(l));
  if (firstIdx !== -1 && lastIdx !== -1 && firstIdx !== lastIdx) {
    W.nameCol = firstIdx;
    W.nameCol2 = lastIdx;
    return;
  }
  W.nameCol2 = null;

  // Otherwise: prefer a header that looks like a name, else the column with
  // the most distinct text values.
  let best = 0, bestScore = -1;
  labels.forEach((label, i) => {
    let score = 0;
    if (/\b(name|full ?name|person|member|participant|employee|student|volunteer)\b/i.test(label)) score += 100;
    if (/\b(first|last|surname|given)\b/i.test(label)) score += 40;
    const vals = rows.slice(0, 200).map(r => (r[i] || '').trim()).filter(Boolean);
    if (vals.length) {
      score += (new Set(vals).size / vals.length) * 20;                 // uniqueness
      if (vals.every(v => /[a-z]/i.test(v) && !/^\d+$/.test(v))) score += 10;
    }
    if (score > bestScore) { bestScore = score; best = i; }
  });
  W.nameCol = best;
}

function stepMapping() {
  if (!W.mapping.length || W.mapping.length !== headerLabels().length) buildDefaultMapping();

  wizardModal.setTitle('Match columns to fields');
  const labels = headerLabels();
  const rows = dataRows();
  const sample = i => rows.slice(0, 3).map(r => (r[i] || '').trim()).filter(Boolean).join(' · ') || '(empty)';

  const grid = el('div.map-grid');
  W.mapping.forEach((m, i) => {
    const select = el('select', {
      onchange: e => {
        const v = e.target.value;
        if (v === '__ignore') { m.mode = 'ignore'; delete m.fieldKey; }
        else if (v === '__new') { m.mode = 'new'; delete m.fieldKey; }
        else { m.mode = 'existing'; m.fieldKey = v; }
        stepMapping();
      },
    }, [
      el('option', { value: '__new', text: `➕ New field “${m.label}”`, selected: m.mode === 'new' }),
      ...State.fields.map(f => el('option', { value: f.key, text: f.label, selected: m.mode === 'existing' && m.fieldKey === f.key })),
      el('option', { value: '__ignore', text: '— Skip this column —', selected: m.mode === 'ignore' }),
    ]);

    grid.append(
      el('div.map-src', { class: m.mode === 'ignore' ? 'is-ignored' : '', style: m.mode === 'ignore' ? { opacity: '.45' } : {} }, [
        labels[i], el('em', { text: sample(i) }),
      ]),
      el('div.arrow', { text: '→' }),
      select,
    );
  });

  /* which column(s) make up the person's name */
  const nameSelect = el('select', { onchange: e => { W.nameCol = +e.target.value; stepMapping(); } },
    labels.map((l, i) => el('option', { value: i, text: l, selected: W.nameCol === i })));

  const nameSelect2 = el('select', {
    onchange: e => { W.nameCol2 = e.target.value === '' ? null : +e.target.value; stepMapping(); },
  }, [
    el('option', { value: '', text: '— none —', selected: W.nameCol2 == null }),
    ...labels.map((l, i) => el('option', { value: i, text: l, selected: W.nameCol2 === i })),
  ]);

  const sampleName = (() => {
    const r = rows[0];
    if (!r) return '';
    const a = (r[W.nameCol] || '').trim();
    const b = W.nameCol2 == null ? '' : (r[W.nameCol2] || '').trim();
    return (a + ' ' + b).trim();
  })();

  /* duplicate handling */
  const dedupeSelect = el('select', { onchange: e => { W.dedupeKey = e.target.value; stepMapping(); } }, [
    el('option', { value: '', text: 'Don’t check — import everything', selected: !W.dedupeKey }),
    ...labels.map((l, i) => el('option', { value: String(i), text: `Match on ${l}`, selected: W.dedupeKey === String(i) })),
  ]);

  const dedupeMode = el('select', { onchange: e => { W.dedupeMode = e.target.value; } }, [
    el('option', { value: 'skip', text: 'Skip the duplicate row', selected: W.dedupeMode === 'skip' }),
    el('option', { value: 'update', text: 'Update the existing person', selected: W.dedupeMode === 'update' }),
  ]);

  /* optionally drop everyone into a list */
  const listSelect = el('select', { onchange: e => { W.targetList = e.target.value; } }, [
    el('option', { value: '', text: 'Unassigned (recommended)', selected: !W.targetList }),
    ...State.lists.map(l => el('option', { value: l.id, text: l.name, selected: W.targetList === l.id })),
  ]);

  const options = el('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(210px,1fr))', gap: '12px', marginTop: '18px', paddingTop: '16px', borderTop: '1px solid var(--border)' } }, [
    el('div', {}, [
      el('label', { text: 'Which column is the person’s name?' }), nameSelect,
      sampleName && el('span.hint', { style: { display: 'block', marginTop: '4px' }, text: `Cards will read “${sampleName}”` }),
    ]),
    el('div', {}, [el('label', { text: 'Join with a second column' }), nameSelect2,
      el('span.hint', { style: { display: 'block', marginTop: '4px' }, text: 'For rosters split into First / Last' })]),
    el('div', {}, [el('label', { text: 'Check for people already here' }), dedupeSelect]),
    W.dedupeKey !== '' && el('div', {}, [el('label', { text: 'When a duplicate is found' }), dedupeMode]),
    el('div', {}, [el('label', { text: 'Put imported people in' }), listSelect]),
  ]);

  wizardModal.setBody([
    el('p.hint', { text: `${rows.length} people ready to import. Columns you skip are left out entirely.`, style: { marginTop: 0, marginBottom: '14px' } }),
    grid,
    options,
  ]);

  wizFoot(
    el('span.steps', {}, ['Step ', el('b', { text: '3' }), ' of 3']),
    [
      el('button.btn', { type: 'button', text: 'Back', onclick: stepPreview }),
      el('button.btn.btn-primary', { type: 'button', text: `Import ${plural(rows.length, 'person', 'people')}`, disabled: !rows.length, onclick: runImport }),
    ],
  );
}

/* ---------- the import itself ---------- */

function runImport() {
  const rows = dataRows();
  const result = { added: 0, updated: 0, skipped: 0, newFields: [] };
  const wasEmpty = State.people.length === 0;

  commit(() => {
    /* 1. create any new fields, remembering which source column feeds each */
    const taken = new Set(State.fields.map(f => f.key));
    const columnField = new Map();          // source index -> field key

    for (const m of W.mapping) {
      if (m.mode === 'ignore') continue;
      if (m.mode === 'existing' && getField(m.fieldKey)) { columnField.set(m.src, m.fieldKey); continue; }
      const key = makeFieldKey(m.label, taken);
      const values = rows.map(r => r[m.src]).filter(v => v !== '' && v != null);
      State.fields.push({ key, label: m.label, type: inferType(values.slice(0, 300)) });
      columnField.set(m.src, key);
      result.newFields.push(m.label);
    }

    /* 2. the name column drives the card title — or, when two columns were
       chosen, a new field joining them (the originals are still imported, so
       sorting by last name stays possible) */
    const nameKey = columnField.get(W.nameCol);
    const secondKey = W.nameCol2 == null ? null : columnField.get(W.nameCol2);
    let combinedKey = null;

    if (nameKey && secondKey && secondKey !== nameKey) {
      combinedKey = makeFieldKey('Name', taken);
      State.fields.unshift({ key: combinedKey, label: 'Name', type: 'text' });
      State.nameField = combinedKey;
      result.newFields.unshift('Name');
    } else if (nameKey) {
      State.nameField = nameKey;
    }

    /* 3. build a lookup for duplicate detection */
    const dedupeIdx = W.dedupeKey === '' ? null : Number(W.dedupeKey);
    const dedupeField = dedupeIdx == null ? null : columnField.get(dedupeIdx);
    const existing = new Map();
    if (dedupeField) {
      for (const p of State.people) {
        const k = String(personValue(p, dedupeField) ?? '').trim().toLowerCase();
        if (k && !existing.has(k)) existing.set(k, p);
      }
    }

    /* 4. add the rows */
    const listId = W.targetList || null;
    let pos = membersOf(listId).length;

    for (const row of rows) {
      const data = {};
      for (const [src, key] of columnField) {
        const v = String(row[src] ?? '').trim();
        if (v) data[key] = v;
      }
      if (combinedKey) {
        const full = `${data[nameKey] ?? ''} ${data[secondKey] ?? ''}`.trim();
        if (full) data[combinedKey] = full;
      }
      if (!Object.keys(data).length) { result.skipped++; continue; }

      if (dedupeField) {
        const k = String(data[dedupeField] ?? '').trim().toLowerCase();
        const hit = k && existing.get(k);
        if (hit) {
          if (W.dedupeMode === 'update') { Object.assign(hit.data, data); result.updated++; }
          else result.skipped++;
          continue;
        }
      }

      const person = { id: uid('p'), data, list: listId, pos: pos++, note: '' };
      State.people.push(person);
      if (dedupeField) {
        const k = String(data[dedupeField] ?? '').trim().toLowerCase();
        if (k) existing.set(k, person);
      }
      result.added++;
    }

    /* 4b. A brand-new workspace starts with a placeholder "Name" field. Once
       the first import has supplied real columns, drop anything still empty so
       the coordinator isn't left with a blank column to explain. Only on the
       first import — later on, an empty field is one the user made on purpose. */
    if (wasEmpty) {
      const used = new Set();
      for (const p of State.people) {
        for (const k in p.data) if (String(p.data[k]).trim()) used.add(k);
      }
      const kept = State.fields.filter(f => used.has(f.key));
      if (kept.length) {
        State.fields = kept;
        if (!kept.some(f => f.key === State.nameField)) State.nameField = kept[0].key;
        if (State.subField && !used.has(State.subField)) State.subField = null;
        State.tagFields = State.tagFields.filter(k => used.has(k));
      }
    }

    /* 5. sensible card subtitle/chips on a first import.
       Categorical fields make good card furniture; the columns the name came
       from would just repeat the title, and a chip reading "FALSE" tells the
       coordinator nothing — so both are left for them to switch on by hand. */
    const nameSources = new Set([State.nameField, nameKey, secondKey].filter(Boolean));
    const BOOLEANS = new Set(['true', 'false', 'yes', 'no', 'y', 'n', '0', '1']);

    const categorical = State.fields
      .filter(f => !nameSources.has(f.key))
      .map(f => {
        const vals = distinctValues(f.key).filter(v => v.value !== BLANK);
        return { key: f.key, n: vals.length, boolish: vals.every(v => BOOLEANS.has(String(v.value).toLowerCase())) };
      })
      .filter(x => x.n > 1 && x.n <= 12 && !x.boolish);

    if (!State.subField) {
      // The richest categorical column says the most in one line.
      const best = categorical.slice().sort((a, b) => b.n - a.n)[0];
      State.subField = best ? best.key
        : (State.fields.find(f => !nameSources.has(f.key) && f.type === 'text')?.key ?? null);
    }
    if (!State.tagFields.length) {
      State.tagFields = categorical
        .filter(x => x.key !== State.subField)
        .sort((a, b) => a.n - b.n)
        .slice(0, 2)
        .map(x => x.key);
    }
  });

  stepSummary(result);
}

function stepSummary(r) {
  wizardModal.setTitle('Import complete');
  const stat = (n, label) => el('div.stat', {}, [el('b', { text: String(n) }), el('span', { text: label })]);

  wizardModal.setBody([
    el('div.summary-stats', {}, [
      stat(r.added, 'added'),
      r.updated ? stat(r.updated, 'updated') : null,
      r.skipped ? stat(r.skipped, 'skipped') : null,
      stat(stats().total, 'people in total'),
    ].filter(Boolean)),
    r.newFields.length
      ? el('p.hint', { text: `New fields created: ${r.newFields.join(', ')}. You can rename or remove them under Fields, and every one of them works as a filter.` })
      : el('p.hint', { text: 'All columns matched fields you already had.' }),
    !State.lists.length
      ? el('p', { style: { marginBottom: 0 }, text: 'Next: create a few lists, then drag people across from Unassigned.' })
      : null,
  ]);

  wizFoot(null, [
    el('button.btn', { type: 'button', text: 'Import another file', onclick: () => { W.sheets = null; W.mapping = []; stepSource(); } }),
    el('button.btn.btn-primary', { type: 'button', text: 'Done', onclick: () => wizardModal.close() }),
  ]);
}
