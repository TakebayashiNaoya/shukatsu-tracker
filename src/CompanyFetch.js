/**
 * 編集時のトリガー(インストール型の onEdit)。
 * - 会社シート: 企業名・企業HP・アイコン・本社所在地が編集されたら、会社辞書 → 企業HPのページの順で空欄を埋め、
 *   必要なら会社辞書に投稿する(条件は decideDictionaryPost_)。
 * このトリガーは利用者の操作でだけ発火し、スクリプトによる書き込みでは発火しない。
 * 例外は外に出さない(編集の操作を止めないため)。
 */

function onEditInstalled(e) {
  try {
    if (!e || !e.range) return;
    const sheet = e.range.getSheet();
    const name = sheet.getName();
    if (name === SHEET_COMPANY) onCompanyEdit_(sheet, e.range, e);
  } catch (err) {
    Logger.log('onEditInstalled: ' + (err && err.stack ? err.stack : err));
    toast_('自動入力でエラーが出ました: ' + (err && err.message ? err.message : err));
  }
}

function toast_(message) {
  try { ss_().toast(message, '就活トラッカー', 6); } catch (e) { /* 表示できなくてもよい */ }
}

/** 編集された範囲の行番号(見出し行を除く)と、編集された列番号(1始まり)の集合 */
function editedArea_(range) {
  const first = Math.max(2, range.getRow());
  const last = range.getRow() + range.getNumRows() - 1;
  const cols = {};
  for (let c = range.getColumn(); c < range.getColumn() + range.getNumColumns(); c++) cols[c] = true;
  return { first: first, last: last, cols: cols };
}

// ================================================================
//  会社シート
// ================================================================

function onCompanyEdit_(sheet, range, e) {
  const H = COMPANY_HEADERS;
  // アイコンの列は任意(消した利用者もいる)。なければ読み書きしない
  const t = readTable_(sheet, [H.id, H.name, H.homepage]);
  const area = editedArea_(range);
  const has = function (h) { return t.col[h] !== undefined; };
  const colOf = function (h) { return t.col[h] + 1; };
  const edited = {
    name: !!area.cols[colOf(H.name)],
    homepage: !!area.cols[colOf(H.homepage)],
    icon: has(H.icon) && !!area.cols[colOf(H.icon)],
    location: has(H.location) && !!area.cols[colOf(H.location)],
  };
  if (!edited.name && !edited.homepage && !edited.icon && !edited.location) return;
  if (area.last < area.first) return;
  // 企業名を1つのセルだけ書き換えたら、応募と説明会の「会社」も新しい名前にそろえる(参照が切れないように)。
  // 元の値が分かるのは1セルの編集のときだけ(複数セルの貼り付けでは分からない)
  if (edited.name && e && range.getNumRows() === 1 && range.getNumColumns() === 1) {
    const oldName = String(e.oldValue === undefined ? '' : e.oldValue).trim();
    const newName = String(e.value === undefined ? '' : e.value).trim();
    if (oldName && newName && oldName !== newName) renameCompanyReferences_(oldName, newName);
  }
  const limit = DICTIONARY_LIMITS.maxRowsPerEdit;
  const last = Math.min(area.last, area.first + limit - 1);
  const ctx = newCompanyContext_();
  for (let r = area.first; r <= last; r++) {
    const rowObj = t.rows[r - 2];
    if (rowObj) processCompanyRow_(sheet, t, rowObj, edited, ctx);
  }
  const notes = companyContextNotes_(ctx);
  if (area.last > last) notes.push('一度に処理するのは ' + limit + ' 行までです。残りの行は企業HPを入れ直してください');
  if (notes.length) toast_(notes.join('\n'));
}

/** 会社の行の処理で共有するもの(辞書の一覧・設定)と、結果の集計 */
function newCompanyContext_() {
  return { list: readDictionaryList_(), settings: null, failed: [], posted: 0, postFailed: 0 };
}

function companyContextNotes_(ctx) {
  const notes = [];
  if (ctx.failed.length) notes.push('次のページから企業名を読めませんでした。企業名を手で入れてください: ' + ctx.failed.join(', '));
  if (ctx.posted) notes.push('会社辞書に ' + ctx.posted + ' 件を共有しました');
  if (ctx.postFailed) notes.push('会社辞書への共有に失敗しました(入力はそのまま使えます)');
  return notes;
}

/**
 * 会社シートの1行について、空欄を埋め、必要なら会社辞書に投稿する。
 * 編集時のトリガーと、Web アプリの保存の両方から呼ぶ。
 * edited: { name, homepage, icon, location }(利用者が変えた項目)
 */
function processCompanyRow_(sheet, t, rowObj, edited, ctx) {
  const H = COMPANY_HEADERS;
  const hasIcon = t.col[H.icon] !== undefined;
  const iconFormula = hasIcon && rowObj.formulas ? rowObj.formulas[t.col[H.icon]] : '';
  const iconValue = hasIcon ? cellText_(t, rowObj, H.icon) : '';
  const row = {
    name: cellText_(t, rowObj, H.name),
    homepage: cellText_(t, rowObj, H.homepage),
    icon: iconFormula ? extractImageUrl_(iconFormula) : iconValue,
    iconIsPlain: !iconFormula && !!iconValue,
    location: cellText_(t, rowObj, H.location),
  };
  const plan = planCompanyEdit_(row, edited, ctx.list);
  if (plan.needFetch) {
    const fetched = fetchCompanyPage_(plan.current.homepage);
    if (!fetched.ok || !fetched.name) ctx.failed.push(plan.current.homepage);
    mergeFetched_(plan, fetched);
  }
  writeCompanyRow_(sheet, t, rowObj.row, plan.writes);

  const post = decideDictionaryPost_(plan.current, plan.entry, edited);
  if (post) {
    ctx.settings = ctx.settings || readSettings_();
    const status = postToDictionary_(ctx.settings, post);
    if (status === 'sent') ctx.posted++;
    else if (status === 'failed') ctx.postFailed++;
  }
  return plan.current;
}

function writeCompanyRow_(sheet, t, row, writes) {
  const H = COMPANY_HEADERS;
  if (writes.name !== undefined) sheet.getRange(row, t.col[H.name] + 1).setValue(sanitizeCellText_(writes.name));
  if (writes.homepage !== undefined) sheet.getRange(row, t.col[H.homepage] + 1).setValue(sanitizeCellText_(writes.homepage));
  if (writes.location !== undefined && t.col[H.location] !== undefined) {
    sheet.getRange(row, t.col[H.location] + 1).setValue(sanitizeCellText_(writes.location));
  }
  if (writes.icon !== undefined && t.col[H.icon] !== undefined) {
    const f = buildImageFormula_(writes.icon);
    if (f) sheet.getRange(row, t.col[H.icon] + 1).setFormula(f);
  }
}

/**
 * 企業HPのページを取得し、企業名とアイコンを取り出す。
 * 応答コードが200番台で HTML のときだけ使う(拒否されたサイトのエラー画面の題名を企業名にしないため)。
 * 戻り値: { ok, name, icon, reason }
 */
function fetchCompanyPage_(homepage) {
  const url = /^https?:\/\//i.test(homepage) ? homepage : 'https://' + homepage;
  try {
    const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true });
    const code = res.getResponseCode();
    const headers = res.getHeaders() || {};
    let contentType = '';
    Object.keys(headers).forEach(function (k) { if (k.toLowerCase() === 'content-type') contentType = String(headers[k]); });
    if (code < 200 || code >= 300) return { ok: false, reason: 'HTTP ' + code };
    if (!/html/i.test(contentType)) return { ok: false, reason: 'HTML ではありません' };
    const blob = res.getBlob();
    const charset = detectCharset_(contentType, blob.getDataAsString('ISO-8859-1').slice(0, 4096));
    const parsed = parseCompanyHtml_(blob.getDataAsString(charset), url);
    return { ok: true, name: parsed.name, icon: parsed.icon };
  } catch (err) {
    return { ok: false, reason: String(err && err.message ? err.message : err) };
  }
}
