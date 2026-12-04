/**
 * 純粋関数: スマホ用画面(Web アプリ)とシートの間の変換・検証・並べ替え。
 *
 * 画面との日時の受け渡しは文字列にする。
 *   'YYYY-MM-DD'        … 終日
 *   'YYYY-MM-DDTHH:mm'  … 時刻つき(T00:00 も時刻つきとして保存する)
 * スクリプトからの書き込みはシートの入力規則で拒否されないので、保存の前にここで検証する。
 */

/** DT → 画面の文字列 */
function dtToInput_(dt) {
  if (!dt) return '';
  return dt.time ? dt.date + 'T' + dt.time : dt.date;
}

/** 画面の文字列 → DT。空なら null、形が違えば例外 */
function inputToDt_(s) {
  const t = String(s === null || s === undefined ? '' : s).trim();
  if (!t) return null;
  const m = t.match(/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/);
  if (!m) throw new Error('日時の形が正しくありません: ' + t);
  const y = +m[1], mo = +m[2], d = +m[3];
  const check = new Date(Date.UTC(y, mo - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) {
    throw new Error('存在しない日付です: ' + t);
  }
  if (m[4] !== undefined && (+m[4] > 23 || +m[5] > 59)) throw new Error('時刻が正しくありません: ' + t);
  return { date: m[1] + '-' + m[2] + '-' + m[3], time: m[4] !== undefined ? m[4] + ':' + m[5] : null };
}

function isHttpUrl_(s) {
  return /^https?:\/\/[^\s"]+$/i.test(String(s || '').trim());
}

/** 文字列を整える(前後の空白を除き、長さを制限する) */
function cleanText_(s, max) {
  const t = String(s === null || s === undefined ? '' : s).trim();
  return max && t.length > max ? t.slice(0, max) : t;
}

/**
 * 応募の入力を検証し、シートに書く形に整える。
 * input: { id, company, round, job, recvStart, recvEnd, recvEndText, targets: [slot],
 *          steps: { slot: { at, format, url, memo } }, periodEnd, result, memo }
 * ctx: { companyNames: [企業名] }
 * 戻り値: { errors: [文字列], app: 整えた値(errors が空のときだけ使う) }
 */
function validateApplicationInput_(kind, input, ctx) {
  const errors = [];
  const slots = KIND_STEPS[kind];
  if (!slots) return { errors: ['種別が正しくありません: ' + kind], app: null };
  const names = stepDisplayNames_(kind);
  const tryDt = function (s, label) {
    try { return inputToDt_(s); } catch (e) { errors.push(label + ': ' + e.message); return null; }
  };
  const company = cleanText_(input.company, 100);
  if (!company) errors.push('会社を選んでください');
  else if ((ctx.companyNames || []).indexOf(company) === -1) errors.push('会社シートにない会社です: ' + company);

  const result = cleanText_(input.result, 10);
  if (result && RESULT_VALUES.indexOf(result) === -1) errors.push('合否が正しくありません: ' + result);

  const targets = [];
  (input.targets || []).forEach(function (slot) {
    if (slots.indexOf(slot) === -1) errors.push('このシートにないステップです: ' + slot);
    else if (targets.indexOf(slot) === -1) targets.push(slot);
  });
  targets.sort(function (a, b) { return slots.indexOf(a) - slots.indexOf(b); });
  // 対象ステップが空 = フロー未確定。どのステップの日付も入れられる
  const allowed = targets.length ? targets : slots;

  const steps = {};
  Object.keys(input.steps || {}).forEach(function (slot) {
    const st = input.steps[slot] || {};
    const label = names[slot] || slot;
    const hasAny = cleanText_(st.at) || cleanText_(st.format) || cleanText_(st.url) || cleanText_(st.memo);
    if (!hasAny) return;
    if (slots.indexOf(slot) === -1) { errors.push('このシートにないステップです: ' + slot); return; }
    if (allowed.indexOf(slot) === -1) { errors.push(label + 'は対象ステップに入っていません'); return; }
    const url = cleanText_(st.url, 500);
    if (url && !isHttpUrl_(url)) errors.push(label + 'の URL は http:// か https:// で始めてください');
    const format = cleanText_(st.format, 20);
    steps[slot] = { dt: tryDt(st.at, label), memo: formatMemo_({ format: format, url: url, free: cleanText_(st.memo, 2000) }) };
  });

  const recvStart = tryDt(input.recvStart, '受付開始');
  const recvEnd = tryDt(input.recvEnd, '受付終了');
  const recvEndText = recvEnd ? '' : cleanText_(input.recvEndText, 30);
  const periodEnd = tryDt(input.periodEnd, STEP_DEFS.period.endHeader);
  if (periodEnd && allowed.indexOf('period') === -1) errors.push(STEP_DEFS.period.endHeader + 'は、実施期間を対象ステップに入れたときだけ入れられます');
  const order = function (a, b, label) {
    if (a && b && dtToEpoch_(b, '23:59') < dtToEpoch_(a, '00:00')) errors.push(label + 'の終わりが始まりより前です');
  };
  order(recvStart, recvEnd, '受付期間');
  order(steps.period && steps.period.dt, periodEnd, '実施期間');

  return {
    errors: errors,
    app: {
      id: cleanText_(input.id, 20),
      company: company,
      round: cleanText_(input.round, 30),
      job: cleanText_(input.job, 100),
      recvStart: recvStart,
      recvEnd: recvEnd,
      recvEndText: recvEndText,
      targetsText: targets.map(function (s) { return names[s]; }).join(', '),
      steps: steps,
      periodEnd: periodEnd,
      result: result,
      memo: cleanText_(input.memo, 5000),
    },
  };
}

/** 説明会の入力を検証する。input: { id, company, name, start, end, format, url, status, memo } */
function validateBriefingInput_(input, ctx) {
  const errors = [];
  const tryDt = function (s, label) {
    try { return inputToDt_(s); } catch (e) { errors.push(label + ': ' + e.message); return null; }
  };
  const company = cleanText_(input.company, 100);
  if (!company) errors.push('会社を選んでください');
  else if ((ctx.companyNames || []).indexOf(company) === -1) errors.push('会社シートにない会社です: ' + company);
  const start = tryDt(input.start, '開始');
  const end = tryDt(input.end, '終了');
  if (start && end && dtToEpoch_(end, '23:59') < dtToEpoch_(start, '00:00')) errors.push('終了が開始より前です');
  const status = cleanText_(input.status, 10);
  if (status && BRIEFING_STATUS_VALUES.indexOf(status) === -1) errors.push('状況が正しくありません: ' + status);
  const format = cleanText_(input.format, 10);
  if (format && ['オンライン', '対面'].indexOf(format) === -1) errors.push('形式はオンラインか対面にしてください');
  const url = cleanText_(input.url, 500);
  if (url && !isHttpUrl_(url)) errors.push('URL は http:// か https:// で始めてください');
  return {
    errors: errors,
    briefing: {
      id: cleanText_(input.id, 20), company: company, name: cleanText_(input.name, 100),
      start: start, end: end, format: format, url: url, status: status, memo: cleanText_(input.memo, 5000),
    },
  };
}

/** 会社の入力を検証する。input: { id, name, homepage, mypage, loginId, priority, location, memo } */
function validateCompanyInput_(input, ctx) {
  const errors = [];
  const name = cleanText_(input.name, 100);
  if (!name) errors.push('企業名を入れてください');
  const sameName = (ctx.companies || []).filter(function (c) { return c.name === name && c.id !== input.id; });
  if (name && sameName.length) errors.push('同じ企業名の会社がもうあります: ' + name);
  const homepage = cleanText_(input.homepage, 500);
  if (homepage && !isHttpUrl_(homepage)) errors.push('企業HP は http:// か https:// で始めてください');
  const mypage = cleanText_(input.mypage, 500);
  if (mypage && !isHttpUrl_(mypage)) errors.push('マイページは http:// か https:// で始めてください');
  const priority = cleanText_(input.priority, 2);
  if (priority && ['高', '中', '低'].indexOf(priority) === -1) errors.push('志望度は 高・中・低 のどれかにしてください');
  return {
    errors: errors,
    company: {
      id: cleanText_(input.id, 20), name: name, homepage: homepage, mypage: mypage,
      loginId: cleanText_(input.loginId, 200), priority: priority,
      location: cleanText_(input.location, DICTIONARY_LIMITS.locationMaxLength), memo: cleanText_(input.memo, 5000),
    },
  };
}

// ================================================================
//  一覧の表示: 今の段階と、次の予定
// ================================================================

/**
 * 応募の今の段階を、シートの色分けと同じ規則で決める。
 * 一番右の日付があるステップが今の段階。色は合否で決まる。
 * app: { kind, result, steps: { slot: 'YYYY-MM-DD[THH:mm]' } }
 * 戻り値: { slot: 今の段階のスロットか '', state: 'current' | 'passed' | 'rejected' | 'declined' | 'none' }
 */
function applicationStage_(app) {
  const slots = KIND_STEPS[app.kind] || [];
  let current = '';
  slots.forEach(function (slot) { if (app.steps && app.steps[slot]) current = slot; });
  if (!current) return { slot: '', state: 'none' };
  const r = String(app.result || '').trim();
  const state = r === '合格' ? 'passed' : r === '不合格' ? 'rejected' : r === '辞退' ? 'declined' : 'current';
  return { slot: current, state: state };
}

/**
 * これからの予定のうち、いちばん近いもの。
 * items: [{ label, at: 'YYYY-MM-DD[THH:mm]' }] / now: 'YYYY-MM-DDTHH:mm'
 * 終日の予定は、その日いっぱいは「これから」とみなす。なければ null。
 */
function nextUpcoming_(items, now) {
  let best = null;
  items.forEach(function (it) {
    if (!it.at) return;
    const end = it.at.length === 10 ? it.at + 'T23:59' : it.at;
    if (end < now) return;
    if (!best || it.at < best.at) best = it;
  });
  return best;
}

/**
 * 一覧の並び: 終わった応募(不合格・辞退)は最後、次の予定が近い順、予定のないものはその後。
 * entries: [{ next: { at } | null, closed: boolean, title }]
 */
function compareListEntries_(a, b) {
  if (a.closed !== b.closed) return a.closed ? 1 : -1;
  if (a.next && b.next) return a.next.at < b.next.at ? -1 : a.next.at > b.next.at ? 1 : 0;
  if (a.next !== b.next && (!a.next || !b.next)) return a.next ? -1 : 1;
  return String(a.title).localeCompare(String(b.title), 'ja');
}
