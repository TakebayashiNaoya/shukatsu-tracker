// Web API のテスト用の、SpreadsheetApp の最小限の偽物(値・メモ・表示形式・数式を持つ)。
const jst = (d) => new Date(d.getTime() + 9 * 3600e3);
const p2 = (n) => String(n).padStart(2, '0');

export const Utilities = {
  formatDate(d, _tz, fmt) {
    const j = jst(d);
    const date = `${j.getUTCFullYear()}-${p2(j.getUTCMonth() + 1)}-${p2(j.getUTCDate())}`;
    const time = `${p2(j.getUTCHours())}:${p2(j.getUTCMinutes())}`;
    if (fmt === 'yyyy-MM-dd') return date;
    if (fmt === 'HH:mm') return time;
    if (fmt === "yyyy-MM-dd'T'HH:mm") return `${date}T${time}`;
    return d.toISOString();
  },
  getUuid: (() => { let n = 0; return () => `${String(++n).padStart(8, '0')}-0000-0000-0000-000000000000`; })(),
};

class FakeSheet {
  constructor(name, rows) {
    this.name = name;
    this.cells = rows.map((r) => r.map((v) => ({ v, note: '', fmt: '', f: '' })));
  }
  cell(r, c) {
    while (this.cells.length < r) this.cells.push([]);
    const row = this.cells[r - 1];
    while (row.length < c) row.push({ v: '', note: '', fmt: '', f: '' });
    return row[c - 1];
  }
  width() { return Math.max(0, ...this.cells.map((r) => r.length)); }
  getName() { return this.name; }
  getLastRow() {
    for (let i = this.cells.length; i > 0; i--) if (this.cells[i - 1].some((c) => c.v !== '' && c.v !== null)) return i;
    return 0;
  }
  getDataRange() { return this.getRange(1, 1, Math.max(this.getLastRow(), 1), Math.max(this.width(), 1)); }
  getRange(r, c, nr = 1, nc = 1) {
    const sh = this;
    const grid = (fn) => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => fn(sh.cell(r + i, c + j))));
    const each = (fn) => { for (let i = 0; i < nr; i++) for (let j = 0; j < nc; j++) fn(sh.cell(r + i, c + j), i, j); };
    const range = {
      getValues: () => grid((x) => x.v),
      getNotes: () => grid((x) => x.note),
      getNumberFormats: () => grid((x) => x.fmt),
      getFormulas: () => grid((x) => x.f),
      setValue: (v) => { each((x) => { x.v = typeof v === 'string' && v.startsWith("'") ? v.slice(1) : v; x.f = ''; }); return range; },
      setValues: (vs) => { each((x, i, j) => { x.v = vs[i][j]; }); return range; },
      setNumberFormat: (f) => { each((x) => { x.fmt = f; }); return range; },
      setNote: (n) => { each((x) => { x.note = n; }); return range; },
      setFormula: (f) => { each((x) => { x.f = f; x.v = ''; }); return range; },
      clearContent: () => { each((x) => { x.v = ''; x.f = ''; }); return range; },
    };
    return range;
  }
  /** テスト用: 見出しで列を探して、ある行のセルを返す */
  at(row, header) {
    const c = this.cells[0].findIndex((x) => x.v === header);
    return this.cell(row, c + 1);
  }
}

export function makeFakeSpreadsheet(sheets) {
  const map = {};
  Object.keys(sheets).forEach((n) => { map[n] = new FakeSheet(n, sheets[n]); });
  const ss = { getSheetByName: (n) => map[n] || null, getId: () => 'ss1', getSpreadsheetTimeZone: () => 'Asia/Tokyo' };
  return {
    sheets: map,
    SpreadsheetApp: { getActiveSpreadsheet: () => ss, openById: () => ss },
  };
}
