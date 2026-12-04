import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadGas } from './load.mjs';

const g = loadGas(['Schema.js', 'Domain.js', 'CompanyParse.js']);
const plain = (v) => JSON.parse(JSON.stringify(v));

// ---------- HTML からの取り出し ----------

test('HTML: og:site_name があればそれを企業名にし、apple-touch-icon の相対 URL を解決する', () => {
  const html = `<html><head><meta charset="utf-8"><title>トップ | 株式会社テスト</title>
    <meta property="og:site_name" content="テスト &amp; Co.">
    <link rel="apple-touch-icon" sizes="180x180" href="/img/apple.png"></head></html>`;
  assert.deepEqual(plain(g.parseCompanyHtml_(html, 'https://www.example.co.jp/ja/index.html')),
    { name: 'テスト & Co.', icon: 'https://www.example.co.jp/img/apple.png' });
});

test('HTML: og がなければ題名から会社の形を表す部分を選び、アイコンがなければ空', () => {
  const html = '<title>\n  採用情報 ｜ 株式会社サンプル\n</title>';
  assert.deepEqual(plain(g.parseCompanyHtml_(html, 'https://sample.jp/')), { name: '株式会社サンプル', icon: '' });
  assert.equal(g.parseCompanyHtml_('<title>SAMPLE GAMES</title>', 'https://s.jp/').name, 'SAMPLE GAMES');
  // 区切りでない「-」(空白なし)で分けない
  assert.equal(g.parseCompanyHtml_('<title>Square-Soft Inc.</title>', 'https://s.jp/').name, 'Square-Soft Inc.');
});

test('HTML: 壊れた HTML・題名なし・危険なアイコン URL でも例外にならない', () => {
  assert.deepEqual(plain(g.parseCompanyHtml_('<html><head><title>', 'https://x.jp/')), { name: '', icon: '' });
  assert.deepEqual(plain(g.parseCompanyHtml_('', 'https://x.jp/')), { name: '', icon: '' });
  const bad = '<link rel="apple-touch-icon" href="javascript:alert(1)"><title>A社</title>';
  assert.deepEqual(plain(g.parseCompanyHtml_(bad, 'https://x.jp/')), { name: 'A社', icon: '' });
  const rel = '<link href="../icon.png" rel="apple-touch-icon-precomposed">';
  assert.equal(g.parseCompanyHtml_(rel, 'https://x.jp/a/b/c.html').icon, 'https://x.jp/a/icon.png');
});

test('文字コード: Content-Type → meta の順、Shift_JIS の別名を正規化', () => {
  assert.equal(g.detectCharset_('text/html; charset=Shift_JIS', ''), 'Shift_JIS');
  assert.equal(g.detectCharset_('text/html', '<meta http-equiv="Content-Type" content="text/html; charset=x-sjis">'), 'Shift_JIS');
  assert.equal(g.detectCharset_('text/html', '<meta charset="EUC-JP">'), 'EUC-JP');
  assert.equal(g.detectCharset_('text/html', '<html>'), 'UTF-8');
});

test('ファビコン: ホスト名(www. を残す)から作る。URL でなければ空', () => {
  assert.equal(g.faviconUrl_('https://www.capcom.co.jp/ja/'), 'https://www.google.com/s2/favicons?domain=www.capcom.co.jp&sz=64');
  assert.equal(g.faviconUrl_('new.jp'), 'https://www.google.com/s2/favicons?domain=new.jp&sz=64');
  assert.equal(g.faviconUrl_('なし'), '');
});

// ---------- 会社辞書の CSV と一覧 ----------

test('CSV: 見出しで列を探し、引用符の中のカンマ・改行・"" を扱う。下の行ほど新しい', () => {
  const csv = '"タイムスタンプ","ドメイン","企業HP","企業名","アイコンURL"\n'
    + '"2026/12/03 10:00:00","a.jp","https://a.jp/","A, Inc.",""\n'
    + '"2026/12/03 11:00:00","b.jp","","B ""社""\n2行目","https://b.jp/i.png"\n';
  const posts = plain(g.parseDictionaryCsv_(csv));
  assert.equal(posts.length, 2);
  assert.equal(posts[0].name, 'A, Inc.');
  assert.equal(posts[1].name, 'B "社"\n2行目');
  assert.ok(posts[1].time > posts[0].time);
  assert.throws(() => g.parseDictionaryCsv_('"x","y"\n"1","2"'));
});

test('一覧: 1ドメイン1行、企業HPは同じドメインのものだけ数え、同名は「企業名(ドメイン)」で区別', () => {
  const list = plain(g.buildDictionaryList_([
    { time: 1, domain: 'a.co.jp', homepage: 'https://evil.example/', name: 'Aグループ', icon: '' },
    { time: 2, domain: 'www.a.co.jp', homepage: 'https://www.a.co.jp/', name: 'Aグループ', icon: 'https://a.co.jp/i.png' },
    { time: 3, domain: 'a-sub.jp', homepage: '', name: 'Aグループ', icon: '' },
    { time: 4, domain: 'b.jp', homepage: '', name: '', icon: '' },  // 企業名が決まらないものは載せない
  ]));
  assert.deepEqual(list.map((e) => e.label), ['Aグループ(a-sub.jp)', 'Aグループ(a.co.jp)']);
  const a = list.find((e) => e.domain === 'a.co.jp');
  assert.equal(a.homepage, 'https://www.a.co.jp/');
  assert.equal(a.icon, 'https://a.co.jp/i.png');
  assert.equal(list.find((e) => e.domain === 'a-sub.jp').homepage, 'https://a-sub.jp/');
});

test('投稿: 項目番号の書式と本文', () => {
  assert.equal(g.parseDictionaryEntries_('entry.1, entry.2'), null);
  const e = g.parseDictionaryEntries_('entry.11,entry.22, entry.33 entry.44');
  assert.deepEqual(plain(g.buildDictionaryPayload_(e, { domain: 'a.jp', homepage: 'https://a.jp/', name: 'A', icon: '' })),
    { 'entry.11': 'a.jp', 'entry.22': 'https://a.jp/', 'entry.33': 'A', 'entry.44': '' });
});

// ---------- 会社シートを編集したときの判断 ----------

const LIST = [
  { label: 'カプコン', name: 'カプコン', homepage: 'https://www.capcom.co.jp/', icon: 'https://capcom.example/i.png', domain: 'capcom.co.jp' },
  { label: 'X社(x1.jp)', name: 'X社', homepage: 'https://x1.jp/', icon: '', domain: 'x1.jp' },
];
const E = (o) => ({ name: false, homepage: false, icon: false, ...o });

test('企業名を一覧から選ぶ: 企業HP・アイコンの空欄を埋め、投稿しない', () => {
  const p = plain(g.planCompanyEdit_({ name: 'カプコン', homepage: '', icon: '' }, E({ name: true }), LIST));
  assert.deepEqual(p.writes, { homepage: 'https://www.capcom.co.jp/', icon: 'https://capcom.example/i.png' });
  assert.equal(p.needFetch, false);
  assert.equal(g.decideDictionaryPost_(p.current, p.entry, E({ name: true })), null);
});

test('企業名を一覧から選ぶ: 「企業名(ドメイン)」は企業名だけに直す。入っている値は上書きしない', () => {
  const p = plain(g.planCompanyEdit_({ name: 'X社(x1.jp)', homepage: '', icon: 'https://mine.example/i.png' }, E({ name: true }), LIST));
  assert.deepEqual(p.writes, { name: 'X社', homepage: 'https://x1.jp/' });
});

test('企業名を一覧から選ぶ: 辞書にアイコンがなければファビコンにする。辞書には送らない', () => {
  const p = plain(g.planCompanyEdit_({ name: 'X社(x1.jp)', homepage: '', icon: '' }, E({ name: true }), LIST));
  assert.equal(p.writes.icon, 'https://www.google.com/s2/favicons?domain=x1.jp&sz=64');
  assert.equal(g.decideDictionaryPost_(p.current, p.entry, E({ name: true })), null);
});

test('企業HPを入れる: 辞書にあれば辞書で埋め、ページは取得しない', () => {
  const p = plain(g.planCompanyEdit_({ name: '', homepage: 'https://capcom.co.jp/ja/', icon: '' }, E({ homepage: true }), LIST));
  assert.deepEqual(p.writes, { name: 'カプコン', icon: 'https://capcom.example/i.png' });
  assert.equal(p.needFetch, false);
});

test('企業HPを入れる: 辞書になければ取得して埋め、取れた企業名を投稿する(一覧を育てる)', () => {
  const p = g.planCompanyEdit_({ name: '', homepage: 'https://new.jp/', icon: '' }, E({ homepage: true }), LIST);
  assert.equal(p.needFetch, true);
  g.mergeFetched_(p, { ok: true, name: '新社', icon: '' });
  assert.deepEqual(plain(p.writes), { name: '新社', icon: 'https://www.google.com/s2/favicons?domain=new.jp&sz=64' });
  // ファビコンサービスの URL は送らない
  assert.deepEqual(plain(g.decideDictionaryPost_(p.current, p.entry, E({ homepage: true }))),
    { domain: 'new.jp', homepage: 'https://new.jp/', name: '新社', icon: '', location: '' });
  // 辞書にある会社の企業HPを入れ直しただけなら送らない
  const known = g.planCompanyEdit_({ name: '', homepage: 'https://www.capcom.co.jp/', icon: '' }, E({ homepage: true }), LIST);
  assert.equal(g.decideDictionaryPost_(known.current, known.entry, E({ homepage: true })), null);
});

test('企業HPを入れる: 取得に失敗したら企業名は空のまま、アイコンはファビコン、投稿しない', () => {
  const p = g.planCompanyEdit_({ name: '', homepage: 'https://ng.jp/', icon: '' }, E({ homepage: true }), LIST);
  g.mergeFetched_(p, { ok: false, reason: 'HTTP 403' });
  assert.deepEqual(plain(p.writes), { icon: 'https://www.google.com/s2/favicons?domain=ng.jp&sz=64' });
  assert.equal(g.decideDictionaryPost_(p.current, p.entry, E({ homepage: true })), null);
});

test('企業名を手で直す: 辞書と違えば投稿し、同じなら投稿しない', () => {
  const p = plain(g.planCompanyEdit_({ name: '株式会社カプコン', homepage: 'https://www.capcom.co.jp/', icon: 'https://capcom.example/i.png' }, E({ name: true }), LIST));
  assert.deepEqual(p.writes, {});
  assert.deepEqual(plain(g.decideDictionaryPost_(p.current, p.entry, E({ name: true }))),
    { domain: 'capcom.co.jp', homepage: 'https://www.capcom.co.jp/', name: '株式会社カプコン', icon: 'https://capcom.example/i.png', location: '' });
  const same = plain(g.planCompanyEdit_({ name: 'カプコン', homepage: 'https://www.capcom.co.jp/', icon: '' }, E({ name: true }), LIST));
  assert.equal(g.decideDictionaryPost_(same.current, same.entry, E({ name: true })), null);
});

test('アイコンに URL を貼る: 画像の数式にし、辞書と違えば投稿。URL でなければ何もしない', () => {
  const p = plain(g.planCompanyEdit_({ name: 'カプコン', homepage: 'https://capcom.co.jp/', icon: 'https://better.example/i.png', iconIsPlain: true }, E({ icon: true }), LIST));
  assert.deepEqual(p.writes, { icon: 'https://better.example/i.png' });
  assert.equal(g.decideDictionaryPost_(p.current, p.entry, E({ icon: true })).icon, 'https://better.example/i.png');
  const bad = plain(g.planCompanyEdit_({ name: 'カプコン', homepage: '', icon: 'ロゴ', iconIsPlain: true }, E({ icon: true }), LIST));
  assert.deepEqual(bad.writes, {});
});

test('企業HPのない行は投稿しない。企業名が長すぎる場合も投稿しない', () => {
  assert.equal(g.decideDictionaryPost_({ name: 'A', homepage: '', icon: '' }, null, E({ name: true })), null);
  assert.equal(g.decideDictionaryPost_({ name: 'あ'.repeat(61), homepage: 'https://a.jp/', icon: '' }, null, E({ name: true })), null);
});


test('ファビコンサービスの URL は辞書に送らず、送られていても数えない', () => {
  const fav = 'https://www.google.com/s2/favicons?domain=capcom.co.jp&sz=64';
  const list = plain(g.buildDictionaryList_([{ time: 1, domain: 'capcom.co.jp', homepage: '', name: 'カプコン', icon: fav }]));
  assert.equal(list[0].icon, '');
  const post = g.decideDictionaryPost_({ name: 'カプコン', homepage: 'https://www.capcom.co.jp/', icon: fav }, null, E({ name: true }));
  assert.equal(post.icon, '');
});

test('本社所在地: 辞書から空欄を埋め、手で入れたら投稿し、CSV からも読む', () => {
  const list = [{ ...LIST[0], location: '大阪府大阪市' }];
  const p = plain(g.planCompanyEdit_({ name: 'カプコン', homepage: '', icon: '', location: '' }, E({ name: true }), list));
  assert.equal(p.writes.location, '大阪府大阪市');
  const typed = g.planCompanyEdit_({ name: 'カプコン', homepage: 'https://www.capcom.co.jp/', icon: '', location: '東京都' }, E({ location: true }), list);
  assert.equal(g.decideDictionaryPost_(typed.current, typed.entry, E({ location: true })).location, '東京都');
  const posts = plain(g.parseDictionaryCsv_('"ドメイン","企業名","本社所在地"\n"a.jp","A","京都府"\n'));
  assert.equal(posts[0].location, '京都府');
  const e = g.parseDictionaryEntries_('entry.1,entry.2,entry.3,entry.4,entry.5');
  assert.equal(g.buildDictionaryPayload_(e, { domain: 'a.jp', location: '京都府' })['entry.5'], '京都府');
  assert.equal(g.buildDictionaryList_([{ time: 1, domain: 'a.jp', name: 'A', location: '京都府' }])[0].location, '京都府');
});
