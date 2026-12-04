import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadGas } from './load.mjs';

const g = loadGas(['Schema.js', 'Domain.js', 'CompanyParse.js', 'WebModel.js']);
const plain = (v) => JSON.parse(JSON.stringify(v));
const CTX = { companyNames: ['A社', 'B社'] };

test('日時の受け渡し: 日付だけは終日、T00:00 は時刻つきのまま。往復しても変わらない', () => {
  assert.deepEqual(plain(g.inputToDt_('2026-12-10')), { date: '2026-12-10', time: null });
  assert.deepEqual(plain(g.inputToDt_('2026-12-10T00:00')), { date: '2026-12-10', time: '00:00' });
  assert.equal(g.dtToInput_(g.inputToDt_('2026-12-10T00:00')), '2026-12-10T00:00');
  assert.equal(g.inputToDt_(''), null);
  assert.throws(() => g.inputToDt_('2026-02-30'));
  assert.throws(() => g.inputToDt_('12/10'));
  assert.throws(() => g.inputToDt_('2026-12-10T24:00'));
});

const app = (over = {}) => ({
  company: 'A社', round: '1次', targets: ['iv1', 'doc'], result: '',
  steps: { iv1: { at: '2027-01-10T14:00', format: 'オンライン', url: 'https://meet.example/x', memo: '持ち物なし' }, doc: { at: '2026-12-01' } },
  recvStart: '2026-11-24', recvEnd: '', recvEndText: '埋まり次第',
  ...over,
});

test('応募の検証: 正しい入力は並べ替えた対象ステップと、形式・URL 入りのメモになる', () => {
  const r = plain(g.validateApplicationInput_('本選考', app(), CTX));
  assert.deepEqual(r.errors, []);
  assert.equal(r.app.targetsText, '応募日, 一次面接');
  assert.equal(r.app.steps.iv1.memo, '形式: オンライン\nURL: https://meet.example/x\n持ち物なし');
  assert.deepEqual(r.app.steps.iv1.dt, { date: '2027-01-10', time: '14:00' });
  assert.equal(r.app.recvEndText, '埋まり次第');
});

test('応募の検証: 対象外のステップの日時・知らない会社・合否・URL・日付の前後をはじく', () => {
  const bad = (over) => g.validateApplicationInput_('本選考', app(over), CTX).errors;
  assert.match(bad({ targets: ['doc'] }).join(), /一次面接は対象ステップに入っていません/);
  assert.match(bad({ company: 'C社' }).join(), /会社シートにない会社/);
  assert.match(bad({ result: '内定' }).join(), /合否/);
  assert.match(bad({ steps: { iv1: { at: '2027-01-10', url: 'javascript:alert(1)' } } }).join(), /URL/);
  assert.match(bad({ recvEnd: '2026-11-01' }).join(), /受付期間の終わりが始まりより前/);
  assert.match(bad({ targets: ['period'] }).join(), /このシートにないステップ/); // 本選考に実施期間はない
});

test('応募の検証: 対象ステップが空(フロー未確定)なら、どのステップの日時・実施終了も入れられる', () => {
  const r = plain(g.validateApplicationInput_('インターン', app({ targets: [], periodEnd: '2027-08-14' }), CTX));
  assert.deepEqual(r.errors, []);
  assert.equal(r.app.targetsText, '');
});

test('応募の検証: 受付終了に日付があれば文字は捨てる。実施終了は実施期間が対象のときだけ', () => {
  const r = plain(g.validateApplicationInput_('本選考', app({ recvEnd: '2026-12-20' }), CTX));
  assert.equal(r.app.recvEndText, '');
  const intern = g.validateApplicationInput_('インターン', app({ targets: ['iv1'], steps: {}, periodEnd: '2027-08-14' }), CTX);
  assert.match(intern.errors.join(), /実施終了は、実施期間を対象ステップに入れたときだけ/);
});

test('説明会・会社の検証', () => {
  assert.deepEqual(plain(g.validateBriefingInput_({ company: 'A社', start: '2026-12-08T14:00', end: '2026-12-08T16:00', status: '予約済' }, CTX)).errors, []);
  assert.match(g.validateBriefingInput_({ company: 'A社', start: '2026-12-08T14:00', end: '2026-12-07', status: '予約済' }, CTX).errors.join(), /終了が開始より前/);
  assert.match(g.validateBriefingInput_({ company: 'A社', status: '満席' }, CTX).errors.join(), /状況/);
  const companies = [{ id: 'x1', name: 'A社' }];
  assert.match(g.validateCompanyInput_({ name: 'A社' }, { companies }).errors.join(), /同じ企業名/);
  assert.deepEqual(plain(g.validateCompanyInput_({ id: 'x1', name: 'A社' }, { companies }).errors), []); // 自分自身はよい
  assert.match(g.validateCompanyInput_({ name: 'B社', homepage: 'ftp://b' }, { companies }).errors.join(), /企業HP/);
});

test('今の段階: 一番右の日付と合否で決まる(シートの色分けと同じ)', () => {
  const st = (steps, result) => plain(g.applicationStage_({ kind: '本選考', result, steps }));
  assert.deepEqual(st({ doc: '2026-12-01', iv1: '2026-12-10T14:00' }, ''), { slot: 'iv1', state: 'current' });
  assert.deepEqual(st({ doc: '2026-12-01' }, '不合格'), { slot: 'doc', state: 'rejected' });
  assert.deepEqual(st({ doc: '2026-12-01', iv2: '2027-01-01' }, '合格'), { slot: 'iv2', state: 'passed' });
  assert.deepEqual(st({}, '辞退'), { slot: '', state: 'none' });
});

test('次の予定と並び: 終日はその日いっぱい有効、終わった応募は最後', () => {
  const now = '2026-12-10T15:00';
  const items = [{ label: '一次面接', at: '2026-12-10T14:00' }, { label: '受付終了', at: '2026-12-10' }, { label: '二次', at: '2026-12-20' }];
  assert.equal(g.nextUpcoming_(items, now).label, '受付終了');
  assert.equal(g.nextUpcoming_([{ label: 'x', at: '2026-12-09' }], now), null);
  const list = [
    { title: 'C', closed: true, next: { at: '2026-12-11' } },
    { title: 'B', closed: false, next: null },
    { title: 'A', closed: false, next: { at: '2026-12-20' } },
    { title: 'D', closed: false, next: { at: '2026-12-12' } },
  ];
  assert.deepEqual(list.sort(g.compareListEntries_).map((x) => x.title), ['D', 'A', 'B', 'C']);
});
