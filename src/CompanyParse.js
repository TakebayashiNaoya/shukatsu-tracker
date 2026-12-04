/**
 * 純粋関数: 企業HPの HTML から企業名・アイコンを取り出す、会社辞書の CSV を読む。
 * GAS の API には触らない。
 */

/** 文字コードを決める。Content-Type → <meta charset> → UTF-8 の順 */
function detectCharset_(contentType, headText) {
  const fromHeader = String(contentType || '').match(/charset\s*=\s*["']?([\w-]+)/i);
  if (fromHeader) return normalizeCharset_(fromHeader[1]);
  const head = String(headText || '');
  const meta = head.match(/<meta[^>]+charset\s*=\s*["']?([\w-]+)/i);
  if (meta) return normalizeCharset_(meta[1]);
  return 'UTF-8';
}

function normalizeCharset_(c) {
  const s = String(c).toLowerCase();
  if (/^(shift_jis|shift-jis|sjis|x-sjis|ms_kanji|windows-31j|cp932)$/.test(s)) return 'Shift_JIS';
  if (/^(euc-jp|x-euc-jp)$/.test(s)) return 'EUC-JP';
  if (/^(iso-2022-jp)$/.test(s)) return 'ISO-2022-JP';
  return 'UTF-8';
}

/** よく使う HTML の文字参照を戻す */
function decodeEntities_(s) {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
  return String(s || '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, function (m, e) {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    const v = named[e.toLowerCase()];
    return v === undefined ? m : v;
  });
}

/** タグの属性を { 名前(小文字): 値 } にする */
function parseAttributes_(tag) {
  const attrs = {};
  const re = /([a-zA-Z_:][\w:.-]*)\s*(?:=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  const body = String(tag).replace(/^<\s*[\w-]+/, '').replace(/\/?>$/, '');
  let m;
  while ((m = re.exec(body)) !== null) {
    const v = m[3] !== undefined ? m[3] : m[4] !== undefined ? m[4] : m[5] !== undefined ? m[5] : '';
    attrs[m[1].toLowerCase()] = decodeEntities_(v);
  }
  return attrs;
}

/** 相対 URL を絶対 URL にする。http/https にならなければ '' */
function resolveUrl_(base, href) {
  const h = String(href || '').trim();
  if (!h) return '';
  if (/^https?:\/\//i.test(h)) return h;
  if (/^[a-z][a-z0-9+.-]*:/i.test(h)) return ''; // data: javascript: など
  const m = String(base || '').match(/^(https?:)\/\/([^\/?#]+)([^?#]*)/i);
  if (!m) return '';
  const scheme = m[1], host = m[2];
  if (h.slice(0, 2) === '//') return scheme + h;
  if (h[0] === '/') return scheme + '//' + host + h;
  const dir = m[3].replace(/[^\/]*$/, '') || '/';
  const parts = (dir + h).split('/');
  const out = [];
  parts.forEach(function (p, i) {
    if (p === '..') { if (out.length > 1) out.pop(); }
    else if (p !== '.' || i === parts.length - 1) out.push(p === '.' ? '' : p);
  });
  return scheme + '//' + host + out.join('/');
}

/**
 * ファビコンを返す Google のサービスの URL。
 * ホスト名は www. を外さずに渡す(capcom.co.jp では見つからず、www.capcom.co.jp なら返るサイトがあるため)。
 */
function faviconUrl_(homepage) {
  if (!normalizeDomain_(homepage)) return '';
  const m = String(homepage).trim().match(/^[a-z][a-z0-9+.-]*:\/\/([^\/?#:]+)/i);
  const host = (m ? m[1] : String(homepage).trim().split(/[\/?#:]/)[0]).toLowerCase().replace(/\.$/, '');
  return 'https://www.google.com/s2/favicons?domain=' + host + '&sz=64';
}

/** 題名の区切り(「採用情報 | 株式会社〇〇」など) */
const TITLE_SEPARATOR_ = /\s*[|｜│:：／«»<>＜＞【】\[\]]\s*|\s+[-–—\/]\s+/;
const CORPORATE_WORD_ = /(株式会社|有限会社|合同会社|（株）|\(株\)|ホールディングス|グループ|Inc\.?|Corporation|Corp\.?|Co\.,?\s*Ltd\.?|Ltd\.?|LLC|Holdings|Group)/i;

/**
 * 題名から企業名らしい部分を選ぶ。
 * 区切りで分け、会社の形を表す語(株式会社・Inc. など)を含む部分があればそれを、なければ全体を使う。
 */
function pickNameFromTitle_(title) {
  const t = String(title || '').replace(/\s+/g, ' ').trim();
  if (!t) return '';
  const parts = t.split(TITLE_SEPARATOR_).map(function (p) { return p.trim(); }).filter(Boolean);
  for (let i = 0; i < parts.length; i++) if (CORPORATE_WORD_.test(parts[i])) return parts[i];
  return t;
}

/**
 * HTML から企業名とアイコンを取り出す。
 * 企業名: og:site_name → <title>。アイコン: apple-touch-icon → なければ ''(呼び出し側でファビコンにする)。
 * 戻り値: { name, icon }
 */
function parseCompanyHtml_(html, pageUrl) {
  const head = String(html || '').slice(0, 200000);
  let siteName = '', icon = '';
  const metas = head.match(/<meta\b[^>]*>/gi) || [];
  metas.forEach(function (tag) {
    const a = parseAttributes_(tag);
    if (!siteName && (a.property === 'og:site_name' || a.name === 'og:site_name') && a.content) siteName = a.content.trim();
  });
  const links = head.match(/<link\b[^>]*>/gi) || [];
  links.forEach(function (tag) {
    const a = parseAttributes_(tag);
    const rel = String(a.rel || '').toLowerCase().split(/\s+/);
    if (!icon && (rel.indexOf('apple-touch-icon') !== -1 || rel.indexOf('apple-touch-icon-precomposed') !== -1)) {
      icon = resolveUrl_(pageUrl, a.href);
    }
  });
  let name = siteName;
  if (!name) {
    const m = head.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    name = m ? pickNameFromTitle_(decodeEntities_(m[1])) : '';
  }
  name = cleanDictionaryName_(name);
  if (icon && !/^https?:\/\/[^\s"]+$/i.test(icon)) icon = '';
  return { name: name, icon: icon };
}

// ================================================================
//  会社辞書の CSV
// ================================================================

/** CSV を2次元配列にする(ダブルクォートの中の改行・カンマ・"" に対応) */
function parseCsv_(text) {
  const rows = [];
  let row = [], field = '', inQuote = false;
  const s = String(text || '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQuote) {
      if (c === '"') {
        if (s[i + 1] === '"') { field += '"'; i++; } else inQuote = false;
      } else field += c;
    } else if (c === '"') inQuote = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

/** 回答シートの見出し(フォームの質問の題名) */
const DICTIONARY_COLUMNS_ = { domain: 'ドメイン', homepage: '企業HP', name: '企業名', icon: 'アイコンURL', location: '本社所在地' };

/**
 * 会社辞書の回答シートの CSV を、投稿の配列にする。
 * time は行の順番(回答シートは送信順に追記されるので、下の行ほど新しい)。
 * 見出しが見つからなければ例外。
 */
function parseDictionaryCsv_(csv) {
  const rows = parseCsv_(csv);
  if (!rows.length) return [];
  const header = rows[0].map(function (h) { return String(h).trim(); });
  const idx = {};
  Object.keys(DICTIONARY_COLUMNS_).forEach(function (k) { idx[k] = header.indexOf(DICTIONARY_COLUMNS_[k]); });
  if (idx.domain < 0 || idx.name < 0) throw new Error('会社辞書の見出しが読めません: ' + header.join(','));
  const posts = [];
  for (let r = 1; r < rows.length; r++) {
    const v = rows[r];
    const get = function (k) { return idx[k] >= 0 ? String(v[idx[k]] || '').trim() : ''; };
    if (!get('domain')) continue;
    posts.push({ time: r, domain: get('domain'), homepage: get('homepage'), name: get('name'), icon: get('icon'), location: get('location') });
  }
  return posts;
}

/**
 * 「会社辞書の項目番号」の設定を読む。
 * 並びは ドメイン,企業HP,企業名,アイコンURL,本社所在地(本社所在地のない4つの形も読める)。
 * 形が正しくなければ null。
 */
function parseDictionaryEntries_(text) {
  const parts = String(text || '').split(/[,\s]+/).filter(Boolean);
  if ((parts.length !== 4 && parts.length !== 5) || !parts.every(function (p) { return /^entry\.\d+$/.test(p); })) return null;
  return { domain: parts[0], homepage: parts[1], name: parts[2], icon: parts[3], location: parts[4] || '' };
}

/**
 * 辞書への投稿の本文を作る。送るのはドメイン・企業HP・企業名・アイコンURL・本社所在地だけ
 * (マイページは、URL に個人を識別する文字列が入ることがあるので送らない)。
 */
function buildDictionaryPayload_(entries, post) {
  const payload = {};
  payload[entries.domain] = post.domain;
  payload[entries.homepage] = post.homepage || '';
  payload[entries.name] = post.name || '';
  payload[entries.icon] = post.icon || '';
  if (entries.location) payload[entries.location] = post.location || '';
  return payload;
}

// ================================================================
//  会社シートを編集したときの判断(書き込みは CompanyFetch.js)
// ================================================================

/**
 * 会社シートの1行が編集されたとき、何を書き込むかを決める。
 * row: { name, homepage, icon: アイコンの URL, iconIsPlain: アイコンのセルが数式でなく URL の文字列か, location }
 * edited: { name, homepage, icon, location }(編集された列)
 * list: 会社辞書の一覧(buildDictionaryList_ の戻り値)
 * 戻り値: { writes: { name?, homepage?, icon?, location? }, current: 書き込み後の行, entry: 対応する辞書の行か null, needFetch }
 * 利用者が入れた値は上書きしない(空の項目だけを埋める)。
 */
function planCompanyEdit_(row, edited, list) {
  const writes = {};
  const cur = {
    name: String(row.name || '').trim(),
    homepage: String(row.homepage || '').trim(),
    icon: String(row.icon || '').trim(),
    location: String(row.location || '').trim(),
  };
  let entry = null;

  // アイコンの列に URL を貼ったら、画像の数式にする
  if (edited.icon && row.iconIsPlain && cur.icon) {
    if (buildImageFormula_(cur.icon)) writes.icon = cur.icon;
    else cur.icon = '';
  }

  // 企業名を一覧から選んだ: 一覧の企業名にそろえ、企業HP・アイコンの空欄を埋める
  if (edited.name && cur.name) {
    const hit = findDictionaryByLabel_(list, cur.name);
    if (hit && (!cur.homepage || normalizeDomain_(cur.homepage) === hit.domain)) {
      entry = hit;
      if (cur.name !== hit.name) writes.name = cur.name = hit.name;
      if (!cur.homepage) writes.homepage = cur.homepage = hit.homepage;
      // 辞書にアイコンがなければファビコンにする(ファビコンは辞書に送らないので、辞書側はいつも空のまま)
      const icon = hit.icon || faviconUrl_(cur.homepage);
      if (!cur.icon && icon) writes.icon = cur.icon = icon;
      if (!cur.location && hit.location) writes.location = cur.location = hit.location;
    }
  }

  // 企業HPを入れた: ドメインで辞書を引き、空欄を埋める
  if (!entry && cur.homepage) entry = findDictionaryByDomain_(list, cur.homepage);
  if (edited.homepage && entry) {
    if (!cur.name) writes.name = cur.name = entry.name;
    if (!cur.icon && entry.icon) writes.icon = cur.icon = entry.icon;
    if (!cur.location && entry.location) writes.location = cur.location = entry.location;
  }

  const needFetch = !!(edited.homepage && normalizeDomain_(cur.homepage) && (!cur.name || !cur.icon));
  return { writes: writes, current: cur, entry: entry, needFetch: needFetch };
}

/** ページから取った企業名・アイコンで、まだ空の項目を埋める。アイコンが取れなければファビコンにする */
function mergeFetched_(plan, fetched) {
  const cur = plan.current;
  if (!cur.name && fetched && fetched.name) plan.writes.name = cur.name = fetched.name;
  if (!cur.icon) {
    const icon = (fetched && fetched.icon) || faviconUrl_(cur.homepage);
    if (icon) plan.writes.icon = cur.icon = icon;
  }
  return plan;
}

/**
 * 会社辞書に投稿する内容を決める。投稿しないなら null。
 * 送るのは次のとき:
 *   - 企業名・アイコン・本社所在地を手で入れた・直した(辞書と違う内容になった場合だけ)
 *   - 辞書にまだない会社の企業HPを入れ、企業名が埋まった(自動で取れた値も送り、一覧を育てる。
 *     誤っていても、誰かが直せば多数決で直した値が勝つ)
 * 辞書と同じ内容なら送らない(一覧から選んだだけの行など)。
 */
function decideDictionaryPost_(current, entry, edited) {
  if (!edited) return null;
  const domain = normalizeDomain_(current.homepage);
  const name = cleanDictionaryName_(current.name);
  if (!domain || !name) return null;
  const known = entry && entry.domain === domain ? entry : null;
  const manual = edited.name || edited.icon || edited.location;
  if (!manual && !(edited.homepage && !known)) return null;
  const icon = /^https:\/\/[^\s"]+$/.test(current.icon || '') && !isFaviconServiceUrl_(current.icon) ? current.icon : '';
  const location = cleanDictionaryLocation_(current.location);
  if (known && known.name === name && (!icon || icon === known.icon) && (!location || location === known.location)) return null;
  const homepage = /^https?:\/\/[^\s"]+$/i.test(current.homepage) ? current.homepage : '';
  return { domain: domain, homepage: homepage, name: name, icon: icon, location: location };
}
