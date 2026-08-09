/* ============================================================
   State, persistence, undo history, filtering.
   One person belongs to at most one list — that is what makes
   "who is unassigned" a meaningful question.
   ============================================================ */

const SCHEMA_VERSION = 1;
const MAX_HISTORY = 30;
const LIST_COLORS = 8;

/* Stands in for "this person has no value for that field" in the filter
   checkboxes. Deliberately un-typeable so it can never collide with a real
   cell value — and a named constant so the two ends always agree. */
const BLANK = '\u0000(blank)';

let State = null;
let History = [];
let Future = [];

/* ---------- ids & helpers ---------- */

let idSeq = 0;
const uid = prefix => `${prefix}_${Date.now().toString(36)}${(idSeq++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

function blankState() {
  return {
    version: SCHEMA_VERSION,
    name: 'Untitled workspace',
    fields: [{ key: 'name', label: 'Name', type: 'text' }],
    nameField: 'name',
    subField: null,
    tagFields: [],
    // Which fields appear on a card is one question (subField/tagFields);
    // whether to show them at all is another, so the choice survives hiding.
    showSub: true,
    showTags: true,
    people: [],
    lists: [],
    savedAt: null,
  };
}

/* ---------- field helpers ---------- */

function makeFieldKey(label, taken) {
  let base = String(label || 'field').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'field';
  if (/^\d/.test(base)) base = 'f_' + base;
  let key = base, n = 2;
  while (taken.has(key)) key = `${base}_${n++}`;
  taken.add(key);
  return key;
}

const getField = key => State.fields.find(f => f.key === key) || null;
const fieldLabel = key => (getField(key)?.label) ?? key;

/** Best guess at a column's type from its values. */
function inferType(values) {
  const seen = values.filter(v => v !== '' && v != null);
  if (!seen.length) return 'text';
  const isNum = seen.every(v => /^-?[\d,]*\.?\d+%?$/.test(String(v).trim()) && /\d/.test(String(v)));
  if (isNum) return 'number';
  const isDate = seen.every(v => /^\d{4}-\d{2}-\d{2}([ T]|$)/.test(String(v)) || /^\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4}$/.test(String(v)));
  if (isDate) return 'date';
  return 'text';
}

function numeric(v) {
  if (v == null || v === '') return null;
  const n = Number(String(v).replace(/[,%\s$]/g, ''));
  return isFinite(n) ? n : null;
}

/** Comparator used for sorting and for the People table. */
function compareValues(a, b, type) {
  const ea = a == null || a === '', eb = b == null || b === '';
  if (ea && eb) return 0;
  if (ea) return 1;                        // blanks always sink
  if (eb) return -1;
  if (type === 'number') { const na = numeric(a), nb = numeric(b); if (na != null && nb != null) return na - nb; }
  if (type === 'date') { const da = Date.parse(a), db = Date.parse(b); if (!isNaN(da) && !isNaN(db)) return da - db; }
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
}

/* ---------- person accessors ---------- */

const personValue = (p, key) => p.data[key] ?? '';
const personName  = p => String(personValue(p, State.nameField) || '').trim() || '(no name)';
const personSub   = p => State.subField ? String(personValue(p, State.subField) || '').trim() : '';
const getPerson   = id => State.people.find(p => p.id === id) || null;
const getList     = id => State.lists.find(l => l.id === id) || null;

function membersOf(listId) {
  return State.people
    .filter(p => (p.list || null) === (listId || null))
    .sort((a, b) => (a.pos ?? 0) - (b.pos ?? 0) || compareValues(personName(a), personName(b), 'text'));
}

/** Rewrite positions in a column as 0,1,2… so floats never degrade. */
function renumber(listId) {
  membersOf(listId).forEach((p, i) => { p.pos = i; });
}

/* ---------- mutations (each one snapshots for undo) ---------- */

/** Wrap any state change so it is undoable, saved and re-rendered.
 *  `fn` returning false means "nothing actually changed" — the history is then
 *  left completely untouched. It matters that the snapshot is only *pushed*
 *  after that: pushing first and popping back would already have dropped the
 *  oldest entry once the history is at its cap. */
function commit(fn, opts = {}) {
  const before = JSON.stringify(State);
  const result = fn();
  if (result === false) return false;

  History.push(before);
  if (History.length > MAX_HISTORY) History.shift();
  Future.length = 0;

  persist();
  if (opts.silent !== true) render();
  return result;
}

function undo() {
  if (!History.length) return false;
  Future.push(JSON.stringify(State));
  State = JSON.parse(History.pop());
  persist(); render();
  return true;
}

function redo() {
  if (!Future.length) return false;
  History.push(JSON.stringify(State));
  State = JSON.parse(Future.pop());
  persist(); render();
  return true;
}

/* Persistence lives in storage.js — it has to juggle the workspace index and
   the optionally linked file together. */

/** Fills in anything an older/hand-edited file is missing. */
function migrate(s) {
  const base = blankState();
  const out = { ...base, ...s, version: SCHEMA_VERSION };
  out.fields = Array.isArray(s.fields) && s.fields.length ? s.fields : base.fields;
  out.fields = out.fields.map(f => ({ key: f.key, label: f.label ?? f.key, type: f.type || 'text' }));
  out.people = (Array.isArray(s.people) ? s.people : []).map((p, i) => ({
    id: p.id || uid('p'),
    data: p.data && typeof p.data === 'object' ? p.data : {},
    list: p.list || null,
    pos: typeof p.pos === 'number' ? p.pos : i,
    note: p.note || '',
  }));
  out.lists = (Array.isArray(s.lists) ? s.lists : []).map(l => ({
    id: l.id || uid('l'),
    name: l.name || 'Untitled list',
    color: Number.isInteger(l.color) ? l.color : 1,
    capacity: Number.isFinite(l.capacity) ? l.capacity : null,
    note: l.note || '',
    collapsed: !!l.collapsed,
  }));
  // Drop assignments pointing at lists that no longer exist.
  const listIds = new Set(out.lists.map(l => l.id));
  for (const p of out.people) if (p.list && !listIds.has(p.list)) p.list = null;
  if (!out.fields.some(f => f.key === out.nameField)) out.nameField = out.fields[0].key;
  if (out.subField && !out.fields.some(f => f.key === out.subField)) out.subField = null;
  out.tagFields = (Array.isArray(out.tagFields) ? out.tagFields : []).filter(k => out.fields.some(f => f.key === k));
  // Workspaces saved before these existed should keep showing everything.
  out.showSub = s.showSub !== false;
  out.showTags = s.showTags !== false;
  return out;
}

/* ---------- filtering ---------- */

/* Anyone the filters exclude is hidden outright, on the board and in the
   People table alike. Column counts read "3 of 12" so it stays obvious that
   more people are there. */
const Filters = {
  q: '',
  assign: 'any',        // 'any' | 'unassigned' | 'assigned' | <listId>
  fields: {},           // key -> {values:[…]} | {min,max} | {contains}
};

function activeFilterCount() {
  let n = 0;
  if (Filters.assign !== 'any') n++;
  for (const k in Filters.fields) if (isFilterActive(Filters.fields[k])) n++;
  return n;
}

function isFilterActive(f) {
  if (!f) return false;
  if (f.values) return f.values.length > 0;
  if (f.contains) return f.contains.trim() !== '';
  return (f.min != null && f.min !== '') || (f.max != null && f.max !== '');
}

function clearFilters() {
  Filters.q = '';
  Filters.assign = 'any';
  Filters.fields = {};
}

/** Does this person pass the field filters + search box? (Assignment filter is separate.) */
function matchesPerson(p) {
  if (Filters.q) {
    const needle = Filters.q.toLowerCase();
    const hay = Object.values(p.data).join(' ').toLowerCase() + ' ' + (p.note || '').toLowerCase();
    if (!hay.includes(needle)) return false;
  }
  for (const key in Filters.fields) {
    const f = Filters.fields[key];
    if (!isFilterActive(f)) continue;
    const raw = personValue(p, key);
    if (f.values) {
      const v = String(raw ?? '').trim();
      if (!f.values.includes(v === '' ? BLANK : v)) return false;
    } else if (f.contains) {
      if (!String(raw ?? '').toLowerCase().includes(f.contains.toLowerCase().trim())) return false;
    } else {
      const n = numeric(raw);
      if (n == null) return false;
      if (f.min != null && f.min !== '' && n < Number(f.min)) return false;
      if (f.max != null && f.max !== '' && n > Number(f.max)) return false;
    }
  }
  return true;
}

function matchesAssignment(p) {
  const a = Filters.assign;
  if (a === 'any') return true;
  if (a === 'unassigned') return !p.list;
  if (a === 'assigned') return !!p.list;
  return p.list === a;
}

const isVisible = p => matchesPerson(p) && matchesAssignment(p);

/** Distinct values for a field, most common first — powers the filter checkboxes. */
function distinctValues(key) {
  const counts = new Map();
  for (const p of State.people) {
    const v = String(personValue(p, key) ?? '').trim();
    const k = v === '' ? BLANK : v;
    counts.set(k, (counts.get(k) || 0) + 1);
  }
  return Array.from(counts, ([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || compareValues(a.value, b.value, getField(key)?.type));
}

/* ---------- stats ---------- */

function stats() {
  const total = State.people.length;
  const assigned = State.people.filter(p => p.list).length;
  return { total, assigned, unassigned: total - assigned, lists: State.lists.length };
}
