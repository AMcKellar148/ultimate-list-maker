/* ============================================================
   Tabular I/O — reads .xlsx / .csv / .tsv, writes .xlsx / .csv.
   No external libraries: .xlsx is a ZIP of XML, so we read the
   ZIP directory ourselves and inflate with the browser's native
   DecompressionStream, then parse the XML with DOMParser.
   ============================================================ */

/* ---------- ZIP reading ---------- */

async function inflateRaw(bytes) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('This browser cannot unzip Excel files. Use Chrome, Edge, Firefox or Safari 16.4+ — or save the sheet as CSV and import that.');
  }
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function unzip(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const dv = new DataView(arrayBuffer);
  const files = new Map();

  // The End Of Central Directory record lives in the last 64KB, after any comment.
  let eocd = -1;
  const from = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= from; i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Not a valid .xlsx file (no ZIP directory found).');

  const count = dv.getUint16(eocd + 10, true);
  const cdOffset = dv.getUint32(eocd + 16, true);
  if (cdOffset === 0xffffffff) throw new Error('ZIP64 archives are not supported. Re-save the workbook from Excel.');

  let p = cdOffset;
  for (let n = 0; n < count; n++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method    = dv.getUint16(p + 10, true);
    const compSize  = dv.getUint32(p + 20, true);
    const nameLen   = dv.getUint16(p + 28, true);
    const extraLen  = dv.getUint16(p + 30, true);
    const cmtLen    = dv.getUint16(p + 32, true);
    const localOff  = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + cmtLen;

    // The local header repeats the name/extra lengths — and they can differ
    // from the central directory's, so always read them here.
    if (dv.getUint32(localOff, true) !== 0x04034b50) continue;
    const lNameLen  = dv.getUint16(localOff + 26, true);
    const lExtraLen = dv.getUint16(localOff + 28, true);
    const start = localOff + 30 + lNameLen + lExtraLen;
    const raw = bytes.subarray(start, start + compSize);

    if (method === 0)      files.set(name, raw);
    else if (method === 8) files.set(name, await inflateRaw(raw));
    // other methods (deflate64, bzip2…) are never produced by Excel
  }
  return files;
}

/* ---------- XML helpers ---------- */

const XML_R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

function parseXml(bytes) {
  const doc = new DOMParser().parseFromString(new TextDecoder().decode(bytes), 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error('Damaged XML inside the workbook.');
  return doc;
}
// Namespace-agnostic: some producers prefix tags (<x:row>), most do not.
const tags = (node, name) => Array.from(node.getElementsByTagNameNS('*', name));
const attr = (el, name) => el.getAttribute(name);

/** "BC" -> 54 (zero-based column index) */
function colToIndex(ref) {
  let n = 0;
  for (let i = 0; i < ref.length; i++) {
    const c = ref.charCodeAt(i);
    if (c < 65 || c > 90) break;
    n = n * 26 + (c - 64);
  }
  return n - 1;
}
/** 0 -> "A", 26 -> "AA" */
function indexToCol(n) {
  let s = '';
  for (n += 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + (n - 1) % 26) + s;
  return s;
}

/* ---------- dates ---------- */

// Built-in number formats that Excel treats as dates/times.
const BUILTIN_DATE_FMTS = new Set([14,15,16,17,18,19,20,21,22,27,28,29,30,31,32,33,34,35,36,45,46,47,50,51,52,53,54,55,56,57,58]);

function looksLikeDateFormat(code) {
  if (!code) return false;
  // Strip quoted literals, escaped chars and colour/condition blocks first,
  // otherwise something like "mm" inside a text literal fools us.
  const bare = code.replace(/"[^"]*"/g, '').replace(/\\./g, '').replace(/\[[^\]]*\]/g, '');
  return /[dmyhs]/i.test(bare) && !/^[^dmyhs]*(general)/i.test(bare);
}

/** Excel serial number -> JS Date (UTC).
 *  Excel wrongly believes 1900 was a leap year, so serial 60 is a phantom
 *  "29 Feb 1900". Serials at or below 59 predate the phantom and need an
 *  epoch one day later than everything after it. */
function serialToDate(serial) {
  const epoch = serial < 60 ? Date.UTC(1899, 11, 31) : Date.UTC(1899, 11, 30);
  return new Date(epoch + Math.round(serial * 86400000));
}
function fmtDate(d) {
  const p = n => String(n).padStart(2, '0');
  const hasTime = d.getUTCHours() || d.getUTCMinutes() || d.getUTCSeconds();
  const base = `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
  return hasTime ? `${base} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}` : base;
}

/* ---------- workbook reading ---------- */

/**
 * @returns {Promise<{name:string, rows:string[][]}[]>} one entry per worksheet
 */
async function readWorkbook(arrayBuffer) {
  const files = await unzip(arrayBuffer);
  const get = name => files.get(name) || files.get(name.replace(/^\//, ''));

  const wbFile = get('xl/workbook.xml');
  if (!wbFile) throw new Error('That .xlsx has no workbook inside — is it really an Excel file?');

  // rId -> path
  const rels = new Map();
  const relFile = get('xl/_rels/workbook.xml.rels');
  if (relFile) {
    for (const r of tags(parseXml(relFile), 'Relationship')) {
      let target = attr(r, 'Target') || '';
      target = target.replace(/^\//, '').replace(/^\.\.\//, '');
      rels.set(attr(r, 'Id'), target.startsWith('xl/') ? target : 'xl/' + target);
    }
  }

  // Shared string table — each <si> may be split across <r> runs.
  const shared = [];
  const ssFile = get('xl/sharedStrings.xml');
  if (ssFile) {
    for (const si of tags(parseXml(ssFile), 'si')) {
      // Drop <rPh> (phonetic hints) so Japanese sheets don't double up.
      for (const ph of tags(si, 'rPh')) ph.remove();
      shared.push(tags(si, 't').map(t => t.textContent).join(''));
    }
  }

  // Style index -> is this cell a date?
  const dateStyles = new Set();
  const stFile = get('xl/styles.xml');
  if (stFile) {
    const st = parseXml(stFile);
    const custom = new Map();
    for (const nf of tags(st, 'numFmt')) custom.set(attr(nf, 'numFmtId'), attr(nf, 'formatCode'));
    const cellXfs = tags(st, 'cellXfs')[0];
    if (cellXfs) {
      tags(cellXfs, 'xf').forEach((xf, i) => {
        const id = attr(xf, 'numFmtId');
        if (id == null) return;
        if (BUILTIN_DATE_FMTS.has(+id) || looksLikeDateFormat(custom.get(id))) dateStyles.add(i);
      });
    }
  }

  const sheets = [];
  for (const sh of tags(parseXml(wbFile), 'sheet')) {
    if (attr(sh, 'state') === 'hidden' || attr(sh, 'state') === 'veryHidden') continue;
    const rid = attr(sh, 'r:id') || sh.getAttributeNS(XML_R_NS, 'id');
    const path = rels.get(rid);
    const data = path && get(path);
    if (!data) continue;
    sheets.push({ name: attr(sh, 'name') || `Sheet ${sheets.length + 1}`, rows: readSheet(parseXml(data), shared, dateStyles) });
  }
  if (!sheets.length) throw new Error('No readable worksheets found in that workbook.');
  return sheets;
}

function readSheet(doc, shared, dateStyles) {
  const rows = [];
  let width = 0;

  for (const rowEl of tags(doc, 'row')) {
    const rowIdx = (+attr(rowEl, 'r') || rows.length + 1) - 1;
    const cells = [];
    let cursor = 0;

    for (const c of tags(rowEl, 'c')) {
      const ref = attr(c, 'r');
      const col = ref ? colToIndex(ref) : cursor;
      cursor = col + 1;

      const type = attr(c, 't');
      let value = '';

      if (type === 'inlineStr') {
        value = tags(c, 't').map(t => t.textContent).join('');
      } else {
        const v = tags(c, 'v')[0];
        const raw = v ? v.textContent : '';
        if (raw === '') value = '';
        else if (type === 's')  value = shared[+raw] ?? '';
        else if (type === 'b')  value = raw === '1' ? 'TRUE' : 'FALSE';
        else if (type === 'e')  value = '';                    // #N/A, #REF! …
        else if (type === 'str') value = raw;                  // cached formula string
        else {
          const s = attr(c, 's');
          const num = Number(raw);
          value = (s != null && dateStyles.has(+s) && isFinite(num) && num > 0)
            ? fmtDate(serialToDate(num))
            : raw;
        }
      }
      cells[col] = value;
      if (col + 1 > width) width = col + 1;
    }
    rows[rowIdx] = cells;
  }

  // Normalise into a dense rectangle so downstream code can index freely.
  const out = [];
  for (let r = 0; r < rows.length; r++) {
    const src = rows[r] || [];
    const line = new Array(width);
    for (let c = 0; c < width; c++) line[c] = (src[c] ?? '').toString().trim();
    out.push(line);
  }
  // Trim trailing all-blank rows.
  while (out.length && out[out.length - 1].every(v => v === '')) out.pop();
  return out;
}

/* ---------- delimited text ---------- */

function detectDelimiter(text) {
  const sample = text.slice(0, 8000).split(/\r?\n/).slice(0, 20).join('\n');
  const counts = [['\t', 0], [',', 0], [';', 0], ['|', 0]];
  let inQuotes = false;
  for (let i = 0; i < sample.length; i++) {
    const ch = sample[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes) { const hit = counts.find(c => c[0] === ch); if (hit) hit[1]++; }
  }
  counts.sort((a, b) => b[1] - a[1]);
  return counts[0][1] > 0 ? counts[0][0] : ',';
}

/** RFC4180-style parser: handles quoted fields, embedded delimiters and newlines. */
function parseDelimited(text, delim) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);      // strip BOM
  delim = delim || detectDelimiter(text);

  const rows = [];
  let row = [], field = '', inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += ch;
    } else if (ch === '"' && field === '') {
      inQuotes = true;
    } else if (ch === delim) {
      row.push(field); field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += ch;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }

  const width = rows.reduce((m, r) => Math.max(m, r.length), 0);
  const out = rows.map(r => {
    const line = new Array(width);
    for (let c = 0; c < width; c++) line[c] = (r[c] ?? '').trim();
    return line;
  });
  while (out.length && out[out.length - 1].every(v => v === '')) out.pop();
  return out;
}

/* ---------- reading a File of any supported type ---------- */

async function readTabularFile(file) {
  const name = (file.name || '').toLowerCase();

  if (/\.(xlsx|xlsm)$/.test(name)) return readWorkbook(await file.arrayBuffer());
  if (/\.xls$/.test(name)) {
    throw new Error('Old .xls format isn’t supported. Open it in Excel and “Save As” .xlsx or .csv.');
  }
  if (/\.(csv|tsv|txt)$/.test(name) || file.type.startsWith('text/')) {
    const text = await file.text();
    return [{ name: file.name.replace(/\.[^.]+$/, ''), rows: parseDelimited(text) }];
  }
  // Unknown extension — sniff for the ZIP magic number "PK".
  const buf = await file.arrayBuffer();
  const head = new Uint8Array(buf.slice(0, 2));
  if (head[0] === 0x50 && head[1] === 0x4b) return readWorkbook(buf);
  return [{ name: file.name, rows: parseDelimited(new TextDecoder().decode(buf)) }];
}

/* ---------- CSV writing ---------- */

function toCsv(rows) {
  const esc = v => {
    const s = v == null ? '' : String(v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return rows.map(r => r.map(esc).join(',')).join('\r\n');
}

/* ---------- XLSX writing ---------- */
/* Entries are STORED (uncompressed) — a perfectly valid ZIP that Excel
   opens happily, and it means we never need a deflate implementation. */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function zipStore(entries) {
  const enc = new TextEncoder();
  const parts = [], central = [];
  let offset = 0;

  for (const { name, text } of entries) {
    const nameBytes = enc.encode(name);
    const data = enc.encode(text);
    const crc = crc32(data);

    const local = new Uint8Array(30 + nameBytes.length);
    const ldv = new DataView(local.buffer);
    ldv.setUint32(0, 0x04034b50, true);
    ldv.setUint16(4, 20, true);          // version needed
    ldv.setUint16(6, 0x0800, true);      // UTF-8 filename flag
    ldv.setUint16(8, 0, true);           // stored
    ldv.setUint32(14, crc, true);
    ldv.setUint32(18, data.length, true);
    ldv.setUint32(22, data.length, true);
    ldv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    parts.push(local, data);

    const cen = new Uint8Array(46 + nameBytes.length);
    const cdv = new DataView(cen.buffer);
    cdv.setUint32(0, 0x02014b50, true);
    cdv.setUint16(4, 20, true);
    cdv.setUint16(6, 20, true);
    cdv.setUint16(8, 0x0800, true);
    cdv.setUint16(10, 0, true);
    cdv.setUint32(16, crc, true);
    cdv.setUint32(20, data.length, true);
    cdv.setUint32(24, data.length, true);
    cdv.setUint16(28, nameBytes.length, true);
    cdv.setUint32(42, offset, true);
    cen.set(nameBytes, 46);
    central.push(cen);

    offset += local.length + data.length;
  }

  const cdSize = central.reduce((n, c) => n + c.length, 0);
  const end = new Uint8Array(22);
  const edv = new DataView(end.buffer);
  edv.setUint32(0, 0x06054b50, true);
  edv.setUint16(8, central.length, true);
  edv.setUint16(10, central.length, true);
  edv.setUint32(12, cdSize, true);
  edv.setUint32(16, offset, true);

  return new Blob([...parts, ...central, end], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

const xmlEscape = s => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  // Excel rejects most control characters outright.
  .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '');

/**
 * @param {{name:string, rows:(string|number)[][]}[]} sheets
 * @returns {Blob} a .xlsx file
 */
function toXlsx(sheets) {
  const safeName = (n, i) => (String(n).replace(/[\\\/\?\*\[\]:]/g, ' ').trim().slice(0, 31) || `Sheet${i + 1}`);

  const sheetXml = rows => {
    const body = rows.map((row, r) => {
      const cells = row.map((val, c) => {
        const ref = indexToCol(c) + (r + 1);
        if (val === '' || val == null) return '';
        if (typeof val === 'number' && isFinite(val)) return `<c r="${ref}"><v>${val}</v></c>`;
        return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(val)}</t></is></c>`;
      }).join('');
      return `<row r="${r + 1}">${cells}</row>`;
    }).join('');
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${body}</sheetData></worksheet>`;
  };

  const entries = [
    { name: '[Content_Types].xml', text: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${
      sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>` },

    { name: '_rels/.rels', text: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>` },

    { name: 'xl/workbook.xml', text: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${XML_R_NS}"><sheets>${
      sheets.map((s, i) => `<sheet name="${xmlEscape(safeName(s.name, i))}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>` },

    { name: 'xl/_rels/workbook.xml.rels', text: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${
      sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>` },

    ...sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, text: sheetXml(s.rows) })),
  ];

  return zipStore(entries);
}
