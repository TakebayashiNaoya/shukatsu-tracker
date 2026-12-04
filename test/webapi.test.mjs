import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadGas } from './load.mjs';
import { Utilities, makeFakeSpreadsheet } from './fake-sheets.mjs';

const SELECTION_HEADERS = ['ID', '会社', '回', '職種', '受付開始', '受付終了', '対象ステップ', '応募日', '筆記試験', '実技試験', '一次面接', '二次面接', '三次面接', '四次面接', '合否', 'メモ'];

const COMPANY_ROWS = [['ID', '企業名', 'アイコン', '企業HP', 'マイページ', 'ログインID', '志望度', '本社所在地', 'メモ'], ['c1', 'A社', '', '', '', '', '', '', ''], ['c2', 'B社', '', '', '', '', '', '', '']];
// アイコンの列を消した会社シート
const COMPANY_ROWS_NO_ICON = COMPANY_ROWS.map((r) => r.filter((_, i) => i !== 2));

function setup(companyRows = COMPANY_ROWS) {
  const fake = makeFakeSpreadsheet({
    会社: companyRows,
    本選考: [SELECTION_HEADERS, ['x1', 'B社', '', '', '', '', '一次面接', '', '', '', '', '', '', '', '', '']],
    インターン: [['ID', '会社', '回', '職種', '受付開始', '受付終了', '対象ステップ', '応募日', '筆記試験', '実技試験', '一次面接', '二次面接', '実施期間', '実施終了', '合否', 'メモ']],
    説明会: [['ID', '会社', '名前', '開始', '終了', '形式', 'URL', '状況', 'メモ']],
    設定: [['同期の状態', '']],
  });
  const g = loadGas(['Schema.js', 'Domain.js', 'CompanyParse.js', 'WebModel.js', 'Sheets.js', 'WebApi.js'], {
    ...fake, Utilities,
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => null }) },
  });
  return { g, sheets: fake.sheets };
}

const input = (over = {}) => ({
  company: 'A社', round: '1次', job: 'プログラマー', targets: ['doc', 'iv1'],
  steps: { doc: { at: '2026-12-01' }, iv1: { at: '2027-01-10T00:00', format: '対面', url: '', memo: '本社3階' } },
  recvStart: '2026-11-24', recvEnd: '', recvEndText: '埋まり次第', result: '', memo: '', ...over,
});

test('応募の追加: 次の空き行に ID つきで書き、終日と 0:00 の時刻つきを表示形式で区別する', () => {
  const { g, sheets } = setup();
  g.saveApplication_('本選考', input());
  const sh = sheets['本選考'];
  assert.equal(sh.at(3, '会社').v, 'A社');
  assert.match(String(sh.at(3, 'ID').v), /^[0-9a-f]{8}$/);
  assert.equal(sh.at(3, '応募日').fmt, 'yyyy/mm/dd');
  assert.equal(sh.at(3, '一次面接').fmt, 'yyyy/mm/dd h:mm');
  assert.equal(Utilities.formatDate(sh.at(3, '一次面接').v, '', "yyyy-MM-dd'T'HH:mm"), '2027-01-10T00:00');
  assert.equal(sh.at(3, '一次面接').note, '形式: 対面\n本社3階');
  assert.equal(sh.at(3, '受付終了').v, '埋まり次第');
  assert.equal(sh.at(3, '対象ステップ').v, '応募日, 一次面接');
  // 読み直すと同じ値になる(T00:00 も時刻つきのまま)
  const app = g.readApplicationsForWeb_('本選考', '2026-12-01T00:00').find((a) => a.company === 'A社');
  assert.equal(app.steps.iv1.at, '2027-01-10T00:00');
  assert.equal(app.steps.doc.at, '2026-12-01');
  assert.equal(app.recvEndText, '埋まり次第');
});

test('応募の更新: ID で行を探し、変わった項目だけを書く。対象外にしたステップの日付は残す', () => {
  const { g, sheets } = setup();
  g.saveApplication_('本選考', input());
  const sh = sheets['本選考'];
  const id = sh.at(3, 'ID').v;
  sh.at(3, '回').note = 'そのまま';
  g.saveApplication_('本選考', input({ id, targets: ['doc'], steps: { doc: { at: '2026-12-02' } }, result: '選考中' }));
  assert.equal(sh.at(3, '回').note, 'そのまま');
  assert.equal(Utilities.formatDate(sh.at(3, '応募日').v, '', 'yyyy-MM-dd'), '2026-12-02');
  assert.ok(sh.at(3, '一次面接').v instanceof Date || Object.prototype.toString.call(sh.at(3, '一次面接').v) === '[object Date]');
  assert.equal(sh.at(3, '合否').v, '選考中');
  assert.equal(sh.at(2, '会社').v, 'B社'); // 別の行に触らない
});

test('応募の保存: 検証に通らなければ何も書かない。ない ID はエラー', () => {
  const { g, sheets } = setup();
  assert.throws(() => g.saveApplication_('本選考', input({ company: 'Z社' })), /会社シートにない会社/);
  assert.equal(sheets['本選考'].getLastRow(), 2);
  assert.throws(() => g.saveApplication_('本選考', input({ id: 'nothere' })), /見つかりません/);
});

test('説明会の追加と、一覧の読み込み', () => {
  const { g, sheets } = setup();
  g.saveBriefing_({ company: 'A社', name: '会社説明会', start: '2026-12-08T14:00', end: '2026-12-08T16:00', status: '予約済', format: 'オンライン', url: 'https://x.example' });
  const sh = sheets['説明会'];
  assert.equal(sh.at(2, '名前').v, '会社説明会');
  assert.equal(sh.at(2, '開始').fmt, 'yyyy/mm/dd h:mm');
  const list = g.readBriefingsForWeb_('2026-12-01T00:00');
  assert.equal(list[0].start, '2026-12-08T14:00');
  assert.equal(list[0].closed, false);
});

test('アイコンの列がない会社シートでも、会社の一覧を読める', () => {
  const { g } = setup(COMPANY_ROWS_NO_ICON);
  const list = g.readCompaniesForWeb_();
  assert.equal(JSON.stringify(list.map((c) => [c.name, c.icon])), JSON.stringify([['A社', ''], ['B社', '']]));
});

test('企業名の変更: 応募と説明会の「会社」を新しい名前にそろえ、ほかの会社には触らない', () => {
  const { g, sheets } = setup();
  g.saveApplication_('本選考', input());
  g.renameCompanyReferences_('B社', 'ビー社');
  assert.equal(sheets['本選考'].at(2, '会社').v, 'ビー社');
  assert.equal(sheets['本選考'].at(3, '会社').v, 'A社');
});
