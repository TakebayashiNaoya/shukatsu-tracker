/**
 * 純粋関数だけを置くファイル。GAS の API(SpreadsheetApp・Calendar・Utilities など)に触らない。
 * Node 上のテストからそのまま呼べるようにするため。
 *
 * 日時は Date を使わず、次の形で受け渡す(タイムゾーンのずれを避けるため)。
 *   DT = { date: 'YYYY-MM-DD', time: 'HH:mm' | null }   time が null なら終日
 */

// ================================================================
//  対象ステップ
// ================================================================

/** 対象ステップのセルの文字列(「応募日, 一次面接」)を名前の配列にする */
function parseTargets_(text) {
  if (text === null || text === undefined) return [];
  return String(text)
    .split(/[,、，]/)
    .map(function (s) { return s.replace(/[\s　]+/g, ''); })
    .filter(function (s) { return s.length > 0; });
}

/** 種別ごとの、スロット → 表示名(見出しの名前)の対応を返す */
function stepDisplayNames_(kind) {
  const names = {};
  (KIND_STEPS[kind] || []).forEach(function (slot) { names[slot] = STEP_DEFS[slot].name; });
  return names;
}

/**
 * スキーマ版1の対象ステップの文字列を版2に直す(書類〆切 → 応募日、消したステップは外す)。
 * 古い名前を含まなければ、そのまま返す。
 */
function upgradeTargetsText_(text) {
  const names = parseTargets_(text);
  const old = names.some(function (n) { return RENAMED_HEADERS_V2[n] || REMOVED_HEADERS_V2.indexOf(n) !== -1; });
  if (!old) return String(text === null || text === undefined ? '' : text);
  return names.filter(function (n) { return REMOVED_HEADERS_V2.indexOf(n) === -1; })
    .map(function (n) { return RENAMED_HEADERS_V2[n] || n; }).join(', ');
}

/** 対象ステップの名前の配列を、スロットの集合({ slot: true })にする。知らない名前は unknown に入れる */
function targetSlots_(kind, targetNames, displayNames) {
  const bySpacelessName = {};
  Object.keys(displayNames).forEach(function (slot) {
    bySpacelessName[displayNames[slot].replace(/[\s　]+/g, '')] = slot;
  });
  const slots = {};
  const unknown = [];
  targetNames.forEach(function (name) {
    const slot = bySpacelessName[name];
    if (slot) slots[slot] = true;
    else unknown.push(name);
  });
  return { slots: slots, unknown: unknown };
}

/**
 * 予定・色分けで使う対象ステップのスロット集合。
 * 対象ステップが空欄なら「フロー未確定」として、その種別の全ステップを対象にする
 * (日付を入れたステップが予定から漏れないように)。
 */
function effectiveTargetSlots_(kind, targetsText, displayNames) {
  const names = parseTargets_(targetsText);
  if (names.length === 0) {
    const all = {};
    (KIND_STEPS[kind] || []).forEach(function (slot) { all[slot] = true; });
    return all;
  }
  return targetSlots_(kind, names, displayNames).slots;
}

// ================================================================
//  日時
// ================================================================

function pad2_(n) { return (n < 10 ? '0' : '') + n; }

/** 'YYYY-MM-DD' に n 日足す(タイムゾーンに依存しない) */
function addDaysStr_(dateStr, n) {
  const p = dateStr.split('-').map(Number);
  const d = new Date(Date.UTC(p[0], p[1] - 1, p[2] + n));
  return d.getUTCFullYear() + '-' + pad2_(d.getUTCMonth() + 1) + '-' + pad2_(d.getUTCDate());
}

/** DT を「2026/12/18」「2026/12/18 18:00」の形の文字にする(予定の説明欄に使う) */
function formatDtJa_(dt) {
  return dt.date.replace(/-/g, '/') + (dt.time ? ' ' + dt.time : '');
}

/** DT を日本時間のエポックミリ秒にする。time が null のときは fallbackTime('HH:mm')を使う */
function dtToEpoch_(dt, fallbackTime) {
  const p = dt.date.split('-').map(Number);
  const t = (dt.time || fallbackTime || '00:00').split(':').map(Number);
  return Date.UTC(p[0], p[1] - 1, p[2], t[0] - 9, t[1]);
}

/** エポックミリ秒を 'YYYY-MM-DDTHH:mm:00+09:00' にする */
function epochToDateTime_(ms) {
  const d = new Date(ms + 9 * 3600 * 1000);
  return d.getUTCFullYear() + '-' + pad2_(d.getUTCMonth() + 1) + '-' + pad2_(d.getUTCDate())
    + 'T' + pad2_(d.getUTCHours()) + ':' + pad2_(d.getUTCMinutes()) + ':00' + TZ_OFFSET;
}

/**
 * 開始〜終了の範囲を、Calendar API の start / end にする。
 * - 終了が空: 時刻つきなら既定の長さ、終日なら1日。
 * - 両方とも終日: 複数日の終日予定(終了日は1日進めて渡す)。
 * - 終日と時刻つきが混ざる: 時刻つきにする。日付だけの開始は 0:00、終了は 23:59 で補う。
 * - 終了が開始より前: { error } を返す。
 */
function rangeTimes_(startDt, endDt, defaultMinutes) {
  if (!startDt) return { error: '開始がありません' };
  if (!endDt) {
    if (!startDt.time) {
      return allDayTimes_(startDt.date, startDt.date);
    }
    const s = dtToEpoch_(startDt);
    return timedTimes_(s, s + defaultMinutes * 60000);
  }
  if (!startDt.time && !endDt.time) {
    if (endDt.date < startDt.date) return { error: '終了が開始より前です' };
    return allDayTimes_(startDt.date, endDt.date);
  }
  const s = dtToEpoch_(startDt, '00:00');
  const e = dtToEpoch_(endDt, '23:59');
  if (e <= s) return { error: '終了が開始より前です' };
  return timedTimes_(s, e);
}

/** 締切の予定: 時刻つきなら「締切の lead 分前〜締切」、終日なら1日 */
function deadlineTimes_(dt, leadMinutes) {
  if (!dt.time) return allDayTimes_(dt.date, dt.date);
  const e = dtToEpoch_(dt);
  return timedTimes_(e - leadMinutes * 60000, e);
}

function allDayTimes_(startDate, lastDate) {
  const exclusiveEnd = addDaysStr_(lastDate, 1);
  return { start: { date: startDate }, end: { date: exclusiveEnd }, allDay: true, key: 'D' + startDate + '/' + exclusiveEnd };
}

function timedTimes_(startMs, endMs) {
  return {
    start: { dateTime: epochToDateTime_(startMs), timeZone: TZ },
    end: { dateTime: epochToDateTime_(endMs), timeZone: TZ },
    allDay: false,
    startMs: startMs,
    key: 'T' + startMs + '/' + endMs,
  };
}

// ================================================================
//  通知
// ================================================================

function reminderNone_() { return { useDefault: false, overrides: [] }; }
function reminderDefault_() { return { useDefault: true }; }

/**
 * 締切の前日に届く通知。予定の開始ではなく、締切の日時を基準に分数を計算する。
 * - 時刻つき: 締切の24時間前(予定が lead 分前から始まるなら 1440 − lead 分前)
 * - 終日: 前日の notifyHour 時(終日予定の開始 0:00 から (24 − notifyHour) 時間前)
 */
function deadlineReminder_(times, deadlineDt, settings) {
  if (!settings.notifyEnabled) return reminderDefault_();
  let minutes;
  if (times.allDay) {
    minutes = (24 - settings.notifyHour) * 60;
  } else {
    const deadlineMs = dtToEpoch_(deadlineDt);
    minutes = 1440 - Math.round((deadlineMs - times.startMs) / 60000);
  }
  minutes = Math.max(0, Math.min(40320, minutes));
  return { useDefault: false, overrides: [{ method: 'popup', minutes: minutes }] };
}

// ================================================================
//  セルのメモ
// ================================================================

/** セルのメモを { format, url, free } に分ける。解析できない行は free に残す */
function parseMemo_(text) {
  const out = { format: '', url: '', free: '' };
  if (!text) return out;
  const free = [];
  String(text).split(/\r?\n/).forEach(function (line) {
    const m = line.match(/^\s*(形式|URL)\s*[:：]\s*(.*)$/);
    if (m && m[1] === '形式' && !out.format) out.format = m[2].trim();
    else if (m && m[1] === 'URL' && !out.url) out.url = m[2].trim();
    else free.push(line);
  });
  out.free = free.join('\n').replace(/^\n+|\n+$/g, '');
  return out;
}

function formatMemo_(memo) {
  const lines = [];
  if (memo.format) lines.push('形式: ' + memo.format);
  if (memo.url) lines.push('URL: ' + memo.url);
  if (memo.free) lines.push(memo.free);
  return lines.join('\n');
}

// ================================================================
//  受付期間の色(条件付き書式の式)
// ================================================================

/**
 * 受付開始・受付終了のセルの色分けに使う、条件付き書式の式(2行目を基準にした相対参照)。
 * 上の規則が優先されるので、受付終了を過ぎた → 締切間近 → 受付中 の順に返す。
 * - 会社が空の行と、合否が不合格・辞退の行には色を付けない
 * - 日時の時刻は無視して日付で比べる(受付終了の当日はまだ受付中)
 * - 受付中: 受付開始の日を過ぎていて、受付終了が空・文字(「埋まり次第」)・今日以降のとき。
 *   受付開始が空でも、受付終了の日付があって今日以降なら受付中とみなす
 * cols: { company, start, end, result }(列の記号) / soonDays: 締切間近にする日数
 * 戻り値: [{ state: 'closed' | 'soon' | 'open', formula }]
 */
function receiptRuleFormulas_(cols, soonDays) {
  const c = '$' + cols.company + '2', s = '$' + cols.start + '2', e = '$' + cols.end + '2', r = '$' + cols.result + '2';
  const active = c + '<>"", ' + r + '<>"不合格", ' + r + '<>"辞退"';
  const endDated = 'ISNUMBER(' + e + ')';
  const notEnded = 'OR(NOT(' + endDated + '), INT(' + e + ')>=TODAY())';
  const started = 'OR(AND(ISNUMBER(' + s + '), INT(' + s + ')<=TODAY()), AND(NOT(ISNUMBER(' + s + ')), ' + endDated + '))';
  return [
    { state: 'closed', formula: '=AND(' + active + ', ' + endDated + ', INT(' + e + ')<TODAY())' },
    { state: 'soon', formula: '=AND(' + active + ', ' + endDated + ', INT(' + e + ')>=TODAY(), INT(' + e + ')-TODAY()<=' + soonDays + ')' },
    { state: 'open', formula: '=AND(' + active + ', ' + started + ', ' + notEnded + ')' },
  ];
}

// ================================================================
//  予定の組み立て
// ================================================================

function roundSuffix_(round) {
  const r = round ? String(round).trim() : '';
  return r ? '(' + r + ')' : '';
}

function joinDescription_(parts) {
  return parts.filter(function (p) { return p && String(p).trim(); }).join('\n');
}

/**
 * 応募1行から、予定(キー → 予定の中身)を組み立てる。
 * app: { id, kind, company, round, recvStart, recvEnd, recvEndNote, targetsText, result,
 *        steps: { slot: { dt, memo } }, periodEnd }
 * recvEndNote: 受付終了に日付でなく文字(「埋まり次第」など)が入っているときの、その文字
 * ctx: { displayNames, mypageUrl, settings: { durationMinutes, deadlineLeadMinutes, notifyEnabled, notifyHour } }
 * 戻り値: { events: { key: event }, warnings: [文字列] }
 */
function buildApplicationEvents_(app, ctx) {
  const events = {};
  const warnings = [];
  if (!app.id || !app.company) return { events: events, warnings: warnings };
  if (RESULT_EXCLUDED.indexOf(String(app.result || '').trim()) !== -1) return { events: events, warnings: warnings };

  const s = ctx.settings;
  const label = app.company + ' ';
  const where = '「' + app.company + roundSuffix_(app.round) + '」';
  const mypage = ctx.mypageUrl ? 'マイページ: ' + ctx.mypageUrl : '';
  const kindColor = app.kind === KIND_INTERN ? COLOR.intern : COLOR.selection;

  // 受付開始: 開始の日だけの予定にする(受付期間を帯の予定にすると、何か月も終日の欄を占めて読みにくいため)。
  // 受付終了の日付か「埋まり次第」などの文字は、説明欄に書く
  if (app.recvStart) {
    const range = app.recvEnd ? rangeTimes_(app.recvStart, app.recvEnd, s.durationMinutes) : null;
    if (range && range.error) {
      warnings.push(where + 'の受付期間: ' + range.error);
    } else {
      const t = rangeTimes_(app.recvStart, null, s.durationMinutes);
      const endText = app.recvEnd ? formatDtJa_(app.recvEnd) : (app.recvEndNote || '');
      const note = endText ? '受付終了: ' + endText : '';
      events[app.id + '.recv'] = makeEvent_(label + '受付開始' + roundSuffix_(app.round), COLOR.gray, t,
        joinDescription_([note, mypage]), reminderNone_());
    }
  }
  // 受付終了(締切として前日に通知する)
  if (app.recvEnd) {
    const t = deadlineTimes_(app.recvEnd, s.deadlineLeadMinutes);
    events[app.id + '.recvEnd'] = makeEvent_(label + '受付終了' + roundSuffix_(app.round), COLOR.gray, t, mypage,
      deadlineReminder_(t, app.recvEnd, s));
  }

  // ステップ
  const targets = effectiveTargetSlots_(app.kind, app.targetsText, ctx.displayNames);
  (KIND_STEPS[app.kind] || []).forEach(function (slot) {
    const cell = app.steps && app.steps[slot];
    if (!cell || !cell.dt) return;
    if (!targets[slot]) return; // 対象外のステップは、日付が残っていても予定にしない
    const def = STEP_DEFS[slot];
    if (def.noEvent) return;    // 応募日は記録だけ
    const title = label + ctx.displayNames[slot];
    const memo = parseMemo_(cell.memo);
    const desc = joinDescription_([mypage, cell.memo]);
    let t;
    if (def.endHeader) {
      t = rangeTimes_(cell.dt, app.periodEnd || null, s.durationMinutes);
    } else {
      t = rangeTimes_(cell.dt, null, s.durationMinutes);
    }
    if (t.error) { warnings.push(where + 'の' + ctx.displayNames[slot] + ': ' + t.error); return; }
    events[app.id + '.' + slot] = makeEvent_(title, kindColor, t, desc, reminderDefault_(), memo.url);
  });

  return { events: events, warnings: warnings };
}

/**
 * 説明会1行から予定を組み立てる。
 * b: { id, company, name, start, end, format, url, status, memo }
 */
function buildBriefingEvents_(b, ctx) {
  const events = {};
  const warnings = [];
  if (!b.id || !b.company || !b.start) return { events: events, warnings: warnings };
  if (BRIEFING_STATUS_SYNCED.indexOf(String(b.status || '').trim() || '予約前') === -1) return { events: events, warnings: warnings };
  const t = rangeTimes_(b.start, b.end || null, ctx.settings.durationMinutes);
  if (t.error) {
    warnings.push('「' + b.company + ' ' + (b.name || '説明会') + '」: ' + t.error);
    return { events: events, warnings: warnings };
  }
  const title = b.company + ' ' + (b.name ? String(b.name).trim() : '説明会');
  const desc = joinDescription_([
    b.format ? '形式: ' + b.format : '',
    b.url ? 'URL: ' + b.url : '',
    b.memo,
  ]);
  events[b.id + '.main'] = makeEvent_(title, COLOR.briefing, t, desc, reminderDefault_(), b.url);
  return { events: events, warnings: warnings };
}

function makeEvent_(title, colorId, times, description, reminders, location) {
  return {
    title: title,
    colorId: colorId,
    start: times.start,
    end: times.end,
    description: description || '',
    location: location || '',
    reminders: reminders,
  };
}

/** 予定の中身から、ハッシュの元になる文字列を作る(変更の検出に使う) */
function eventHashSource_(ev) {
  return JSON.stringify([ev.title, ev.colorId, ev.start, ev.end, ev.description, ev.location, ev.reminders]);
}

// ================================================================
//  会社辞書・外部から取った文字列
// ================================================================

/** URL からドメインを取り出す(小文字、先頭の www. を除く)。取り出せなければ '' */
function normalizeDomain_(url) {
  const m = String(url || '').trim().match(/^[a-z][a-z0-9+.-]*:\/\/([^\/?#:]+)/i);
  const host = m ? m[1] : String(url || '').trim().split(/[\/?#:]/)[0];
  const h = host.toLowerCase().replace(/\.$/, '');
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(h)) return '';
  return h.replace(/^www\./, '');
}

/**
 * 会社辞書の投稿から、あるドメインの企業名・企業HP・アイコン・本社所在地を多数決で選ぶ。
 * posts: [{ time: 新しいほど大きい数, domain, homepage, name, icon, location }]
 * 項目ごとに別々に数える。同数なら新しい投稿を採る。条件を満たさない投稿は数えない。
 * 戻り値: { name, homepage, icon, location }(決まらない項目は '')
 */
function pickDictionaryEntry_(posts, domain) {
  const d = normalizeDomain_('https://' + String(domain || ''));
  if (!d) return { name: '', homepage: '', icon: '', location: '' };
  const same = (posts || []).filter(function (p) { return normalizeDomain_('https://' + String(p.domain || '')) === d; });
  return voteEntry_(same, d);
}

/** 同じドメインの投稿だけを渡して、多数決の結果を返す */
function voteEntry_(posts, domain) {
  const names = {}, homepages = {}, icons = {}, locations = {};
  posts.forEach(function (p) {
    const time = Number(p.time) || 0;
    const name = cleanDictionaryName_(p.name);
    if (name) tally_(names, name, time);
    const hp = String(p.homepage || '').trim();
    if (/^https?:\/\/[^\s"]+$/i.test(hp) && normalizeDomain_(hp) === domain) tally_(homepages, hp, time);
    const icon = String(p.icon || '').trim();
    if (/^https:\/\/[^\s"]+$/.test(icon) && !isFaviconServiceUrl_(icon)) tally_(icons, icon, time);
    const location = cleanDictionaryLocation_(p.location);
    if (location) tally_(locations, location, time);
  });
  return { name: winner_(names), homepage: winner_(homepages), icon: winner_(icons), location: winner_(locations) };
}

/**
 * Google のファビコンサービスの URL か。企業HPからいつでも作り直せるので、会社辞書には入れない
 * (作り方を直したときに、古い形の URL が辞書に残り続けないようにするため)。
 */
function isFaviconServiceUrl_(url) {
  return /^https:\/\/www\.google\.com\/s2\/favicons\?/i.test(String(url || ''));
}

/** 投稿された本社所在地を整える。数えない値(空・長すぎる)は '' */
function cleanDictionaryLocation_(location) {
  const n = String(location || '').replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
  return n && n.length <= DICTIONARY_LIMITS.locationMaxLength ? n : '';
}

/** 投稿された企業名を整える。数えない名前(空・長すぎる)は '' */
function cleanDictionaryName_(name) {
  const n = String(name || '').replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
  return n && n.length <= DICTIONARY_LIMITS.nameMaxLength ? n : '';
}

/**
 * 会社辞書の全投稿から、企業名のプルダウンに使う一覧を作る(1ドメイン1行、企業名が決まったものだけ)。
 * 同じ企業名が複数のドメインにあれば、表示名を「企業名(ドメイン)」にして区別する。
 * 戻り値: [{ label, name, homepage, icon, domain, location }](表示名の順)
 */
function buildDictionaryList_(posts) {
  const groups = {};
  (posts || []).forEach(function (p) {
    const d = normalizeDomain_('https://' + String(p.domain || ''));
    if (!d) return;
    (groups[d] = groups[d] || []).push(p);
  });
  const list = [];
  Object.keys(groups).forEach(function (d) {
    const e = voteEntry_(groups[d], d);
    if (!e.name) return;
    list.push({ label: e.name, name: e.name, homepage: e.homepage || 'https://' + d + '/', icon: e.icon, domain: d, location: e.location });
  });
  const count = {};
  list.forEach(function (e) { count[e.name] = (count[e.name] || 0) + 1; });
  list.forEach(function (e) { if (count[e.name] > 1) e.label = e.name + '(' + e.domain + ')'; });
  list.sort(function (a, b) { return a.label < b.label ? -1 : a.label > b.label ? 1 : 0; });
  return list;
}

/** プルダウンで選んだ表示名(「企業名(ドメイン)」を含む)から、一覧の行を探す。なければ null */
function findDictionaryByLabel_(list, label) {
  const l = String(label || '').trim();
  if (!l) return null;
  for (let i = 0; i < list.length; i++) if (list[i].label === l) return list[i];
  return null;
}

/** ドメインか URL で一覧の行を探す。なければ null */
function findDictionaryByDomain_(list, domainOrUrl) {
  const d = normalizeDomain_(domainOrUrl);
  if (!d) return null;
  for (let i = 0; i < list.length; i++) if (list[i].domain === d) return list[i];
  return null;
}

function tally_(table, value, time) {
  const cur = table[value] || { count: 0, latest: 0 };
  cur.count++;
  cur.latest = Math.max(cur.latest, time);
  table[value] = cur;
}

function winner_(table) {
  let best = '', bestCount = 0, bestLatest = -1;
  Object.keys(table).forEach(function (v) {
    const t = table[v];
    if (t.count > bestCount || (t.count === bestCount && t.latest > bestLatest)) {
      best = v; bestCount = t.count; bestLatest = t.latest;
    }
  });
  return best;
}

/** 外部から取った文字列をセルに書くとき、数式として解釈されないようにする */
function sanitizeCellText_(s) {
  const text = String(s === null || s === undefined ? '' : s);
  return /^[=+\-@]/.test(text) ? "'" + text : text;
}

/** =IMAGE("URL") の数式から URL を取り出す。取り出せなければ '' */
function extractImageUrl_(formula) {
  const m = String(formula || '').match(/^=\s*IMAGE\(\s*"((?:[^"]|"")*)"/i);
  return m ? m[1].replace(/""/g, '"') : '';
}

/** アイコンの URL から =IMAGE("URL") を作る。http/https 以外は '' */
function buildImageFormula_(url) {
  const u = String(url || '').trim();
  if (!/^https?:\/\/[^\s]+$/i.test(u)) return '';
  return '=IMAGE("' + u.replace(/"/g, '""') + '")';
}
