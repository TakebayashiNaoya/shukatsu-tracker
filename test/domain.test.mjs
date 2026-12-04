import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadGas } from './load.mjs';

const g = loadGas(['Schema.js', 'Domain.js']);
const plain = (v) => JSON.parse(JSON.stringify(v)); // vm の中のオブジェクトを比較できる形にする
const D = (date, time = null) => ({ date, time });

const SETTINGS = { durationMinutes: 60, deadlineLeadMinutes: 30, notifyEnabled: true, notifyHour: 9 };
const ctxFor = (kind, extra = {}) => ({
  displayNames: g.stepDisplayNames_(kind, {}),
  mypageUrl: 'https://mypage.example/',
  settings: SETTINGS,
  ...extra,
});

// ---------- 対象ステップ ----------

test('対象ステップ: カンマ・読点・空白の揺れを吸収する', () => {
  assert.deepEqual(plain(g.parseTargets_('書類〆切, 一次面接')), ['書類〆切', '一次面接']);
  assert.deepEqual(plain(g.parseTargets_('書類〆切、 一次 面接，最終面接')), ['書類〆切', '一次面接', '最終面接']);
  assert.deepEqual(plain(g.parseTargets_('')), []);
  assert.deepEqual(plain(g.parseTargets_(null)), []);
});

test('対象ステップ: 部分一致しない・知らない名前は unknown', () => {
  const names = g.stepDisplayNames_('本選考', {});
  const r = plain(g.targetSlots_('本選考', ['面接', '一次面接'], names));
  assert.deepEqual(r.slots, { iv1: true });
  assert.deepEqual(r.unknown, ['面接']);
});

test('ステップ: 本選考は応募日〜四次面接、インターンは一次・二次と実施期間。最終面接・その他・作品提出はない', () => {
  assert.deepEqual(Object.values(plain(g.stepDisplayNames_('本選考'))),
    ['応募日', '筆記試験', '実技試験', '一次面接', '二次面接', '三次面接', '四次面接']);
  assert.deepEqual(Object.values(plain(g.stepDisplayNames_('インターン'))),
    ['応募日', '筆記試験', '実技試験', '一次面接', '二次面接', '実施期間']);
});

test('版1の対象ステップ: 書類〆切は応募日に、消したステップは外す。古い名前がなければそのまま', () => {
  assert.equal(g.upgradeTargetsText_('書類〆切, 作品提出, 一次面接, 最終面接, その他1'), '応募日, 一次面接');
  assert.equal(g.upgradeTargetsText_('応募日, 一次面接'), '応募日, 一次面接');
  assert.equal(g.upgradeTargetsText_(''), '');
});

// ---------- 日時 ----------

test('終日: 終了日を1日進めて渡す(月末・年末をまたぐ)', () => {
  assert.equal(g.addDaysStr_('2026-12-31', 1), '2027-01-01');
  assert.equal(g.addDaysStr_('2027-02-28', 1), '2027-03-01');
  const t = plain(g.rangeTimes_(D('2026-12-10'), null, 60));
  assert.deepEqual(t.start, { date: '2026-12-10' });
  assert.deepEqual(t.end, { date: '2026-12-11' });
});

test('時刻つき: 終了が空なら既定の長さ、明示した終了があればそれを使う', () => {
  const a = plain(g.rangeTimes_(D('2026-12-10', '14:00'), null, 60));
  assert.equal(a.start.dateTime, '2026-12-10T14:00:00+09:00');
  assert.equal(a.end.dateTime, '2026-12-10T15:00:00+09:00');
  const b = plain(g.rangeTimes_(D('2026-12-10', '14:00'), D('2026-12-10', '16:00'), 60));
  assert.equal(b.end.dateTime, '2026-12-10T16:00:00+09:00');
});

test('0:00 ちょうどの時刻つきは終日にならない', () => {
  const t = plain(g.rangeTimes_(D('2026-12-10', '00:00'), null, 60));
  assert.equal(t.allDay, false);
  assert.equal(t.start.dateTime, '2026-12-10T00:00:00+09:00');
});

test('複数日: 両方終日なら終日の複数日、混在なら 0:00 / 23:59 で補う', () => {
  const allDay = plain(g.rangeTimes_(D('2026-11-24'), D('2026-12-18'), 60));
  assert.deepEqual([allDay.start, allDay.end], [{ date: '2026-11-24' }, { date: '2026-12-19' }]);
  const mixed = plain(g.rangeTimes_(D('2026-12-01'), D('2026-12-10', '17:00'), 60));
  assert.equal(mixed.start.dateTime, '2026-12-01T00:00:00+09:00');
  assert.equal(mixed.end.dateTime, '2026-12-10T17:00:00+09:00');
  const mixed2 = plain(g.rangeTimes_(D('2026-12-01', '10:00'), D('2026-12-10'), 60));
  assert.equal(mixed2.end.dateTime, '2026-12-10T23:59:00+09:00');
});

test('終了が開始より前なら error', () => {
  assert.ok(g.rangeTimes_(D('2026-12-10'), D('2026-12-09'), 60).error);
  assert.ok(g.rangeTimes_(D('2026-12-10', '15:00'), D('2026-12-10', '14:00'), 60).error);
});

// ---------- 締切と通知 ----------

test('時刻つきの締切: 30分前〜締切、通知は締切の24時間前', () => {
  const dt = D('2026-12-10', '17:00');
  const t = plain(g.deadlineTimes_(dt, 30));
  assert.equal(t.start.dateTime, '2026-12-10T16:30:00+09:00');
  assert.equal(t.end.dateTime, '2026-12-10T17:00:00+09:00');
  const r = plain(g.deadlineReminder_(g.deadlineTimes_(dt, 30), dt, SETTINGS));
  assert.deepEqual(r, { useDefault: false, overrides: [{ method: 'popup', minutes: 1410 }] });
});

test('深夜 0:15 の締切でも、通知は前日の 0:15(前々日にならない)', () => {
  const dt = D('2026-12-10', '00:15');
  const t = g.deadlineTimes_(dt, 30);
  const r = plain(g.deadlineReminder_(t, dt, SETTINGS));
  const notifyAt = t.startMs - r.overrides[0].minutes * 60000;
  assert.equal(g.epochToDateTime_(notifyAt), '2026-12-09T00:15:00+09:00');
});

test('終日の締切: 前日 9:00 に通知(開始 0:00 の 900 分前)', () => {
  const dt = D('2026-12-10');
  const r = plain(g.deadlineReminder_(g.deadlineTimes_(dt, 30), dt, SETTINGS));
  assert.equal(r.overrides[0].minutes, 900);
});

test('前日通知をオフにすると、カレンダーの既定に任せる', () => {
  const dt = D('2026-12-10');
  const r = plain(g.deadlineReminder_(g.deadlineTimes_(dt, 30), dt, { ...SETTINGS, notifyEnabled: false }));
  assert.deepEqual(r, { useDefault: true });
});

// ---------- 応募の予定 ----------

const baseApp = (over = {}) => ({
  id: 'a1b2c3d4', kind: '本選考', company: 'ATLUS', round: '1次',
  recvStart: D('2026-11-24'), recvEnd: D('2026-12-18'),
  targetsText: '応募日, 一次面接',
  result: '選考中',
  steps: {
    doc: { dt: D('2026-12-01'), memo: '' },          // 応募日は記録だけ
    iv1: { dt: D('2027-01-20', '14:00'), memo: '形式: オンライン\nURL: https://meet.example/x\n持ち物なし' },
    iv2: { dt: D('2027-02-01', '10:00'), memo: '' }, // 対象外なので予定にしない
  },
  ...over,
});

test('応募: 受付開始・受付終了・対象ステップだけが予定になる。応募日は予定にしない', () => {
  const r = plain(g.buildApplicationEvents_(baseApp(), ctxFor('本選考')));
  assert.deepEqual(Object.keys(r.events).sort(), ['a1b2c3d4.iv1', 'a1b2c3d4.recv', 'a1b2c3d4.recvEnd']);
  // 受付期間は帯にせず、開始の日だけの予定にして、終了日を説明欄に書く
  const recv = r.events['a1b2c3d4.recv'];
  assert.equal(recv.title, 'ATLUS 受付開始(1次)');
  assert.deepEqual([recv.start, recv.end], [{ date: '2026-11-24' }, { date: '2026-11-25' }]);
  assert.match(recv.description, /^受付終了: 2026\/12\/18\nマイページ:/);
  assert.equal(r.events['a1b2c3d4.recv'].colorId, '8');
  assert.deepEqual(r.events['a1b2c3d4.recv'].reminders, { useDefault: false, overrides: [] });
  assert.equal(r.events['a1b2c3d4.recvEnd'].title, 'ATLUS 受付終了(1次)');
  assert.equal(r.events['a1b2c3d4.iv1'].colorId, '3');
  assert.equal(r.events['a1b2c3d4.iv1'].title, 'ATLUS 一次面接');
  assert.match(r.events['a1b2c3d4.iv1'].description, /^マイページ: https:\/\/mypage\.example\//);
  assert.match(r.events['a1b2c3d4.iv1'].description, /URL: https:\/\/meet\.example\/x/);
  assert.equal(r.events['a1b2c3d4.iv1'].location, 'https://meet.example/x');
});

test('応募: 対象ステップが空欄(フロー未確定)なら、日付を入れたステップはすべて予定になる', () => {
  const r = plain(g.buildApplicationEvents_(baseApp({ targetsText: '' }), ctxFor('本選考')));
  assert.deepEqual(Object.keys(r.events).sort(), ['a1b2c3d4.iv1', 'a1b2c3d4.iv2', 'a1b2c3d4.recv', 'a1b2c3d4.recvEnd']);
  const all = plain(g.effectiveTargetSlots_('インターン', '  ', g.stepDisplayNames_('インターン')));
  assert.deepEqual(Object.keys(all), ['doc', 'written', 'practical', 'iv1', 'iv2', 'period']);
});

test('応募: 不合格・辞退なら予定は0件', () => {
  for (const result of ['不合格', '辞退']) {
    const r = plain(g.buildApplicationEvents_(baseApp({ result }), ctxFor('本選考')));
    assert.deepEqual(Object.keys(r.events), []);
  }
});

test('応募: 受付終了だけあるときは受付期間を作らず、受付終了だけ作る', () => {
  const r = plain(g.buildApplicationEvents_(baseApp({ recvStart: null, steps: {} }), ctxFor('本選考')));
  assert.deepEqual(Object.keys(r.events), ['a1b2c3d4.recvEnd']);
});

test('応募: 受付終了が空か「埋まり次第」なら、受付開始の日だけの予定にし、文字を説明欄に書く', () => {
  const r = plain(g.buildApplicationEvents_(baseApp({ recvEnd: null, recvEndNote: '埋まり次第', steps: {} }), ctxFor('本選考')));
  assert.deepEqual(Object.keys(r.events), ['a1b2c3d4.recv']);
  const ev = r.events['a1b2c3d4.recv'];
  assert.equal(ev.title, 'ATLUS 受付開始(1次)');
  assert.deepEqual([ev.start, ev.end], [{ date: '2026-11-24' }, { date: '2026-11-25' }]);
  assert.match(ev.description, /^受付終了: 埋まり次第\nマイページ:/);
  const blank = plain(g.buildApplicationEvents_(baseApp({ recvEnd: null, steps: {} }), ctxFor('本選考')));
  assert.equal(blank.events['a1b2c3d4.recv'].description, 'マイページ: https://mypage.example/');
});

test('インターン: 実施期間〜実施終了は複数日、色は赤', () => {
  const app = baseApp({
    kind: 'インターン', recvStart: null, recvEnd: null, targetsText: '実施期間',
    steps: { period: { dt: D('2027-08-01'), memo: '' } }, periodEnd: D('2027-08-14'),
  });
  const r = plain(g.buildApplicationEvents_(app, ctxFor('インターン')));
  const ev = r.events['a1b2c3d4.period'];
  assert.deepEqual([ev.start, ev.end], [{ date: '2027-08-01' }, { date: '2027-08-15' }]);
  assert.equal(ev.colorId, '11');
});

test('応募: 時刻つきの受付期間も、受付開始は1件の予定にし、終了の時刻を説明欄に書く', () => {
  const r = plain(g.buildApplicationEvents_(
    baseApp({ recvStart: D('2026-11-04', '00:00'), recvEnd: D('2026-12-14', '18:00'), targetsText: '' }), ctxFor('本選考')));
  const recv = r.events['a1b2c3d4.recv'];
  assert.equal(recv.title, 'ATLUS 受付開始(1次)');
  assert.match(recv.description, /^受付終了: 2026\/12\/14 18:00\n/);
  assert.ok(r.events['a1b2c3d4.recvEnd']);
});

test('応募: 受付期間の終了が開始より前なら予定にせず警告', () => {
  const r = plain(g.buildApplicationEvents_(baseApp({ recvEnd: D('2026-11-01'), targetsText: '' }), ctxFor('本選考')));
  assert.equal(r.events['a1b2c3d4.recv'], undefined);
  assert.equal(r.warnings.length, 1);
});

// ---------- 説明会 ----------

test('説明会: 予約前・予約済だけ予定になり、明示した終了を使う', () => {
  const b = { id: 'b1', company: 'CAPCOM', name: '会社説明会', start: D('2026-12-05', '14:00'), end: D('2026-12-05', '16:00'), format: 'オンライン', url: 'https://x.example', status: '予約済', memo: '' };
  const r = plain(g.buildBriefingEvents_(b, ctxFor('本選考')));
  const ev = r.events['b1.main'];
  assert.equal(ev.title, 'CAPCOM 会社説明会');
  assert.equal(ev.colorId, '9');
  assert.equal(ev.end.dateTime, '2026-12-05T16:00:00+09:00');
  for (const status of ['参加済', '不参加']) {
    assert.deepEqual(Object.keys(plain(g.buildBriefingEvents_({ ...b, status }, ctxFor('本選考'))).events), []);
  }
  // 状況が空なら予約前として扱う
  assert.equal(Object.keys(plain(g.buildBriefingEvents_({ ...b, status: '' }, ctxFor('本選考'))).events).length, 1);
});

// ---------- メモ ----------

test('メモ: 形式・URL・自由記述の往復で、手書きの行を壊さない', () => {
  const text = '持ち物: 筆記用具\n形式: 対面\nURL: https://a.example\n本社3階';
  const m = plain(g.parseMemo_(text));
  assert.equal(m.format, '対面');
  assert.equal(m.url, 'https://a.example');
  assert.equal(m.free, '持ち物: 筆記用具\n本社3階');
  assert.equal(g.formatMemo_(m), '形式: 対面\nURL: https://a.example\n持ち物: 筆記用具\n本社3階');
});

// ---------- 会社辞書・外部の文字列 ----------

test('ドメインの正規化: 小文字化・www. の除去・URL 以外は空', () => {
  assert.equal(g.normalizeDomain_('https://WWW.Capcom.co.jp/ja/'), 'capcom.co.jp');
  assert.equal(g.normalizeDomain_('capcom.co.jp'), 'capcom.co.jp');
  assert.equal(g.normalizeDomain_('javascript:alert(1)'), '');
  assert.equal(g.normalizeDomain_(''), '');
});

test('会社辞書: 多数決、同数なら新しいほう、www. の有無は同じドメイン', () => {
  const posts = [
    { time: 1, domain: 'www.capcom.co.jp', name: 'カプコン', icon: 'https://a.example/1.png' },
    { time: 2, domain: 'capcom.co.jp', name: 'CAPCOM', icon: 'https://a.example/2.png' },
    { time: 3, domain: 'capcom.co.jp', name: 'CAPCOM', icon: 'https://a.example/1.png' },
    { time: 9, domain: 'capcom.co.jp', name: 'いたずら', icon: 'https://a.example/3.png' },
    { time: 5, domain: 'sega.co.jp', name: 'SEGA', icon: '' },
  ];
  assert.deepEqual(plain(g.pickDictionaryEntry_(posts, 'capcom.co.jp')), { name: 'CAPCOM', homepage: '', icon: 'https://a.example/1.png', location: '' });
  const tie = [
    { time: 1, domain: 'x.jp', name: 'A', icon: '' },
    { time: 2, domain: 'x.jp', name: 'B', icon: '' },
  ];
  assert.equal(g.pickDictionaryEntry_(tie, 'x.jp').name, 'B');
});

test('会社辞書: 60文字超の名前と https 以外のアイコンは数えない', () => {
  const posts = [
    { time: 1, domain: 'x.jp', name: 'あ'.repeat(61), icon: 'http://a.example/1.png' },
    { time: 2, domain: 'x.jp', name: 'X社', icon: 'javascript:alert(1)' },
  ];
  assert.deepEqual(plain(g.pickDictionaryEntry_(posts, 'x.jp')), { name: 'X社', homepage: '', icon: '', location: '' });
});

test('外部の文字列: 先頭が = + - @ なら文字列として書く', () => {
  assert.equal(g.sanitizeCellText_('=1+1'), "'=1+1");
  assert.equal(g.sanitizeCellText_('@user'), "'@user");
  assert.equal(g.sanitizeCellText_('CAPCOM'), 'CAPCOM');
});

test('アイコンの数式: 作成と取り出しの往復、http/https 以外は作らない', () => {
  const f = g.buildImageFormula_('https://a.example/i.png?x="y"');
  assert.equal(f, '=IMAGE("https://a.example/i.png?x=""y""")');
  assert.equal(g.extractImageUrl_(f), 'https://a.example/i.png?x="y"');
  assert.equal(g.buildImageFormula_('javascript:alert(1)'), '');
  assert.equal(g.extractImageUrl_('CAPCOM'), '');
});

// ---------- 受付期間の色 ----------

// 条件付き書式の式を JS で評価する(この式で使う関数と演算子だけに対応)
function evalSheetFormula(formula, cells, today) {
  const js = formula.slice(1)
    .replace(/\$([A-Z]+)2/g, (_, col) => JSON.stringify(cells[col] ?? ''))
    .replace(/<>/g, '!==');
  const AND = (...a) => a.every(Boolean), OR = (...a) => a.some(Boolean), NOT = (x) => !x;
  const ISNUMBER = (x) => typeof x === 'number', INT = Math.floor, TODAY = () => today;
  return Function('AND', 'OR', 'NOT', 'ISNUMBER', 'INT', 'TODAY', `return (${js});`)(AND, OR, NOT, ISNUMBER, INT, TODAY);
}

test('受付期間の色: 終了を過ぎた=灰、7日以内=オレンジ、受付中=水色、不合格・辞退と受付前は色なし', () => {
  const rules = g.receiptRuleFormulas_({ company: 'B', start: 'E', end: 'F', result: 'O' }, 7);
  const today = 100; // シリアル値の日付
  const stateOf = (cells) => {
    const hit = rules.find((r) => evalSheetFormula(r.formula, { B: 'A社', ...cells }, today));
    return hit ? hit.state : 'none';
  };
  assert.equal(stateOf({ E: 80, F: 99 }), 'closed');
  assert.equal(stateOf({ E: 80, F: 100.75 }), 'soon');          // 当日の18:00締切はまだ受付中(締切間近)
  assert.equal(stateOf({ E: 80, F: 107 }), 'soon');
  assert.equal(stateOf({ E: 80, F: 108 }), 'open');
  assert.equal(stateOf({ E: 80, F: '埋まり次第' }), 'open');
  assert.equal(stateOf({ E: 80 }), 'open');                     // 終了が空でも、開始を過ぎていれば受付中
  assert.equal(stateOf({ F: 120 }), 'open');                    // 開始が空で、終了が先
  assert.equal(stateOf({ E: 101, F: 130 }), 'none');            // 受付前
  assert.equal(stateOf({}), 'none');
  assert.equal(stateOf({ E: 80, F: 105, O: '不合格' }), 'none');
  assert.equal(stateOf({ E: 80, F: 99, O: '辞退' }), 'none');
  assert.equal(stateOf({ E: 80, F: 105, O: '選考中' }), 'soon');
  assert.equal(rules.find((r) => evalSheetFormula(r.formula, { E: 80, F: 99 }, today)), undefined); // 会社が空の行
});
