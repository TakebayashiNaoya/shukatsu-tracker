import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadGas } from './load.mjs';
import { makeFakeGas } from './fake-gas.mjs';

const CAL = 'cal@example';

/** テスト用の予定(Domain.js の makeEvent_ と同じ形) */
const ev = (title, date) => ({
  title, colorId: '3',
  start: { date }, end: { date },
  description: '', location: '', reminders: { useDefault: true },
});

const desiredOf = (n, prefix = 'r') => {
  const d = {};
  for (let i = 0; i < n; i++) d[`${prefix}${i}.iv1`] = ev(`会社${i} 一次面接`, `2027-01-${String(10 + (i % 18)).padStart(2, '0')}`);
  return d;
};

/** 偽物の環境で src を読み込み、syncCore_ を呼べる状態にする */
function setup(opts) {
  const fake = makeFakeGas(opts);
  const g = loadGas(['Schema.js', 'Domain.js', 'Sync.js'], fake.globals);
  const props = fake.globals.PropertiesService.getScriptProperties();
  const sync = (desired, o = {}) => g.syncCore_(desired, CAL, props, o);
  return { fake, g, props, sync };
}

test('初回: すべて作成し、2回目は変更なしでカレンダーにアクセスしない', () => {
  const { fake, sync } = setup();
  const desired = desiredOf(3);
  const r1 = sync(desired);
  assert.equal(r1.created, 3);
  assert.equal(fake.calendar.length, 3);
  fake.resetCalls();
  const r2 = sync(desired);
  assert.equal(r2.unchanged, 3);
  assert.deepEqual(fake.calls, { list: 0, insert: 0, update: 0, remove: 0 });
});

test('並び替えに相当(キーの順番が変わる)でもカレンダーにアクセスしない', () => {
  const { fake, sync } = setup();
  const desired = desiredOf(3);
  sync(desired);
  fake.resetCalls();
  const reversed = Object.fromEntries(Object.entries(desired).reverse());
  sync(reversed);
  assert.deepEqual(fake.calls, { list: 0, insert: 0, update: 0, remove: 0 });
});

test('行の削除: その行の予定だけ消える', () => {
  const { fake, sync } = setup();
  const desired = desiredOf(3);
  sync(desired);
  delete desired['r1.iv1'];
  const r = sync(desired);
  assert.equal(r.removed, 1);
  assert.deepEqual(fake.keysInCalendar(), ['r0.iv1', 'r2.iv1']);
});

test('対応表を全部消して同期しても、新規作成は0件', () => {
  const { fake, sync } = setup();
  const desired = desiredOf(5);
  sync(desired);
  for (const k of Object.keys(fake.store)) if (k.startsWith('NMAP_')) delete fake.store[k];
  const r = sync(desired);
  assert.equal(r.created, 0);
  assert.equal(r.rebuilt, true);
  assert.equal(fake.calendar.length, 5);
});

test('対応表が消えたあとに行を削除・不合格にしても、予定が回収される', () => {
  const { fake, sync } = setup();
  const desired = desiredOf(4);
  sync(desired);
  for (const k of Object.keys(fake.store)) if (k.startsWith('NMAP_')) delete fake.store[k];
  delete desired['r0.iv1']; // 行の削除
  delete desired['r3.iv1']; // 不合格になって予定にしなくなった
  const r = sync(desired);
  assert.equal(r.created, 0);
  assert.equal(r.removed, 2);
  assert.deepEqual(fake.keysInCalendar(), ['r1.iv1', 'r2.iv1']);
});

test('同じキーの予定が2件あれば、1件にまとまる', () => {
  const { fake, sync } = setup();
  const desired = desiredOf(1);
  sync(desired);
  fake.calendar.push({ ...structuredClone(fake.calendar[0]), id: 'dup1' });
  for (const k of Object.keys(fake.store)) if (k.startsWith('NMAP_')) delete fake.store[k];
  sync(desired);
  assert.equal(fake.calendar.length, 1);
});

test('全件を再同期: カレンダー側で手で動かした予定が戻る', () => {
  const { fake, sync } = setup();
  const desired = desiredOf(2);
  sync(desired);
  fake.calendar[0].start = { date: '2099-01-01' };
  sync(desired); // 通常の同期では戻らない(カレンダー側の変更を確認しない)
  assert.equal(fake.calendar[0].start.date, '2099-01-01');
  const r = sync(desired, { force: true });
  assert.equal(r.created, 0);
  assert.equal(fake.calendar.find((e) => e.id === fake.calendar[0].id).start.date, desired['r0.iv1'].start.date);
});

test('予定を手で削除されていたら、作り直す(重複しない)', () => {
  const { fake, sync } = setup();
  const desired = desiredOf(2);
  sync(desired);
  fake.calendar.splice(0, 1);
  desired['r0.iv1'] = ev('会社0 一次面接(変更)', '2027-01-10'); // ハッシュを変えて更新を試みさせる
  sync(desired);
  assert.deepEqual(fake.keysInCalendar(), ['r0.iv1', 'r1.iv1']);
});

test('作成の上限: 21件目で止まり、手動同期で上限を上げれば全部作れる', () => {
  const { fake, sync } = setup();
  const desired = desiredOf(25);
  const r1 = sync(desired);
  assert.equal(r1.created, 20);
  assert.equal(r1.breakerTripped, true);
  const r2 = sync(desired, { maxCreates: 25 });
  assert.equal(r2.created, 5);
  assert.equal(fake.calendar.length, 25);
});

test('安全装置が3回続くと、定期同期のトリガーだけが消える', () => {
  const { fake, sync } = setup({ triggers: ['syncToCalendar', 'onEditInstalled'] });
  for (let i = 0; i < 3; i++) {
    // 毎回、新しい21件を作ろうとさせる
    sync(desiredOf(21, `x${i}_`));
  }
  assert.deepEqual(fake.triggers.map((t) => t.handler), ['onEditInstalled']);
});

test('stopTrigger は syncToCalendar のトリガーを消し、編集時のトリガーは残す', () => {
  const { fake, g } = setup({ triggers: ['syncToCalendar', 'onEditInstalled', 'syncToCalendar'] });
  g.stopTrigger();
  assert.deepEqual(fake.triggers.map((t) => t.handler), ['onEditInstalled']);
});

test('削除の上限: 51件目で止まる', () => {
  const { fake, sync } = setup();
  const desired = desiredOf(60);
  sync(desired, { maxCreates: 60 });
  const r = sync({});
  assert.equal(r.removed, 50);
  assert.equal(r.breakerTripped, true);
  assert.equal(fake.calendar.length, 10);
});

test('planCounts_: 作成と削除の見込み件数', () => {
  const { sync, g, props } = setup();
  sync(desiredOf(3));
  const next = desiredOf(5);
  delete next['r0.iv1'];
  const c = JSON.parse(JSON.stringify(g.planCounts_(next, props)));
  assert.deepEqual(c, { creates: 2, deletes: 1, mapEmpty: false });
});

test('予定には trackerKey・説明欄・通知が入る', () => {
  const { fake, sync } = setup();
  const d = { 'a.doc': { ...ev('A社 書類〆切', '2027-01-10'), description: 'マイページ: https://x', reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 900 }] }, location: 'https://meet' } };
  sync(d);
  const e = fake.calendar[0];
  assert.equal(e.extendedProperties.shared.trackerKey, 'a.doc');
  assert.equal(e.description, 'マイページ: https://x');
  assert.equal(e.reminders.overrides[0].minutes, 900);
  assert.equal(e.location, 'https://meet');
});
