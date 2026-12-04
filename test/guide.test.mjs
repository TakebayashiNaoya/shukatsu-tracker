import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadGas } from './load.mjs';

const g = loadGas(['Schema.js', 'Guide.js']);
const rows = JSON.parse(JSON.stringify(g.guideRows_()));

test('使い方: 行の形がそろっていて、色見本はシートで使う色と同じ', () => {
  for (const r of rows) {
    assert.ok(['title', 'h', 'p', 'color'].includes(r[0]), r[0]);
    assert.equal(typeof r[1], 'string');
    assert.ok(r[1].length > 0);
    if (r[0] === 'color') assert.match(r[2], /^#[0-9a-f]{6}$/);
  }
  const colors = rows.filter((r) => r[0] === 'color').map((r) => r[2]);
  for (const c of [...Object.values(g.$('STEP_FILL')), ...Object.values(g.$('RECV_FILL'))]) assert.ok(colors.includes(c), c);
});

test('使い方: メニュー名・設定の項目名は実物と同じ', () => {
  const text = rows.map((r) => r[1]).join('\n');
  for (const k of ['dictPostEnabled', 'notifyEnabled', 'notifyHour']) assert.ok(text.includes(g.$('SETTING_KEYS')[k]), k);
  for (const m of ['初期設定', '今すぐ同期', '全件を再同期', '診断', '同期を止める', '同期を再開', '書式と入力規則を直す', '会社を五十音順に並べ替え']) {
    assert.ok(text.includes('「' + m + '」') || text.includes('→ ' + m), m);
  }
});

test('使い方: 一番上の版は CHANGELOG の最新の版と同じ', async () => {
  const fs = await import('node:fs');
  const log = fs.readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8');
  const latest = log.match(/^## (\S+) \((\d{4}-\d{2}-\d{2})\)/m);
  assert.ok(latest, 'CHANGELOG に版の見出しがない');
  assert.equal(g.$('APP_VERSION'), latest[1]);
  assert.equal(g.$('APP_VERSION_DATE'), latest[2]);
  assert.ok(rows[1][1].includes('版: ' + latest[1]));
});
