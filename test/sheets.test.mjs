import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadGas } from './load.mjs';

// 日本時間で書式化する Utilities.formatDate の偽物(yyyy-MM-dd と HH:mm だけ)
const jst = (d) => new Date(d.getTime() + 9 * 3600e3);
const p = (n) => String(n).padStart(2, '0');
let uuidSeq = 0;
const Utilities = {
  formatDate(d, _tz, fmt) {
    const j = jst(d);
    if (fmt === 'yyyy-MM-dd') return `${j.getUTCFullYear()}-${p(j.getUTCMonth() + 1)}-${p(j.getUTCDate())}`;
    if (fmt === 'HH:mm') return `${p(j.getUTCHours())}:${p(j.getUTCMinutes())}`;
    throw new Error('未対応: ' + fmt);
  },
  getUuid: () => `0000000${++uuidSeq}`.slice(-8) + '-0000-0000-0000-000000000000',
};
const g = loadGas(['Schema.js', 'Domain.js', 'Sheets.js'], { Utilities });

/** 日本時間の日時から Date を作る */
const J = (y, m, d, hh = 0, mm = 0) => new Date(Date.UTC(y, m - 1, d, hh - 9, mm));

/** readTable_ の戻り値と同じ形の、テスト用の表 */
function table(headers, rows, written) {
  const col = {};
  headers.forEach((h, i) => { col[h] = i; });
  return {
    sheet: {
      getName: () => 'テスト',
      getRange: (r, c, nr) => ({ setValues: (v) => written.push({ r, c, nr, v }) }),
    },
    headers,
    col,
    rows: rows.map((r, i) => ({ row: i + 2, values: r.values, notes: r.notes || r.values.map(() => ''), formats: r.formats || r.values.map(() => '') })),
  };
}

test('日時のセル: 表示形式に h があれば時刻つき(0:00 も)、なければ終日', () => {
  const t = table(['ID', '一次面接'], [
    { values: ['a', J(2026, 12, 10)], formats: ['', 'yyyy/mm/dd'] },
    { values: ['b', J(2026, 12, 10)], formats: ['', 'yyyy/mm/dd h:mm'] },
    { values: ['c', J(2026, 12, 10, 14, 30)], formats: ['', 'm/d h:mm'] },
  ], []);
  const dt = (i) => JSON.parse(JSON.stringify(g.cellDt_(t, t.rows[i], '一次面接', [], 'x')));
  assert.deepEqual(dt(0), { date: '2026-12-10', time: null });
  assert.deepEqual(dt(1), { date: '2026-12-10', time: '00:00' });
  assert.deepEqual(dt(2), { date: '2026-12-10', time: '14:30' });
});

test('日時のセル: 日付でない値(0 や文字列)は予定にせず警告', () => {
  const t = table(['ID', '一次面接'], [
    { values: ['a', 0] },
    { values: ['b', '来週'] },
    { values: ['c', ''] },
  ], []);
  const warnings = [];
  assert.equal(g.cellDt_(t, t.rows[0], '一次面接', warnings, 'A社'), null);
  assert.equal(g.cellDt_(t, t.rows[1], '一次面接', warnings, 'B社'), null);
  assert.equal(g.cellDt_(t, t.rows[2], '一次面接', warnings, 'C社'), null);
  assert.equal(warnings.length, 2);
});

test('ID: 空と重複だけ採番し直し、空行には振らない。変更があるときだけ書く', () => {
  const written = [];
  const t = table(['ID', '会社'], [
    { values: ['aaaa1111', 'A社'] },
    { values: ['', 'B社'] },
    { values: ['aaaa1111', 'C社'] }, // 行ごとコピーした重複
    { values: ['', ''] },             // 空行
  ], written);
  const changed = g.ensureIds_(t);
  assert.equal(changed, 2);
  const ids = t.rows.map((r) => r.values[0]);
  assert.equal(ids[0], 'aaaa1111');
  assert.ok(ids[1] && ids[1] !== 'aaaa1111');
  assert.ok(ids[2] && ids[2] !== 'aaaa1111' && ids[2] !== ids[1]);
  assert.equal(ids[3], '');
  assert.equal(written.length, 1);

  const again = [];
  t.sheet.getRange = () => ({ setValues: (v) => again.push(v) });
  assert.equal(g.ensureIds_(t), 0);
  assert.equal(again.length, 0);
});
