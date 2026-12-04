/**
 * 会社辞書(ADR-0005)の読み込み・一覧シートへの書き込み・投稿。
 *
 * - 読み込み: 作者の回答シートを、公開リンクの CSV として認証なしで読み、多数決で1ドメイン1行にまとめて
 *   非表示の「会社辞書」シートに写す。企業名のプルダウンと、編集時の自動入力はこのシートだけを見る
 *   (編集のたびに通信しないため)。
 * - 投稿: 作者のフォームの送信 URL へ、ドメイン・企業HP・企業名・アイコンURL・本社所在地だけを送る。
 * どちらも失敗してよい(辞書なしで動く)。失敗しても編集や同期は止めない。
 */

/** 回答シートを CSV で読む URL */
function dictionaryCsvUrl_(sheetId) {
  return 'https://docs.google.com/spreadsheets/d/' + encodeURIComponent(sheetId) + '/gviz/tq?tqx=out:csv';
}

/** 回答シートを読み、投稿の配列を返す。読めなければ例外 */
function fetchDictionaryPosts_(sheetId) {
  const res = UrlFetchApp.fetch(dictionaryCsvUrl_(sheetId), { muteHttpExceptions: true, followRedirects: true });
  const code = res.getResponseCode();
  if (code < 200 || code >= 300) throw new Error('会社辞書を読めませんでした(HTTP ' + code + ')');
  const text = res.getContentText('UTF-8');
  // 公開されていないとログイン画面の HTML が返る
  if (/^\s*</.test(text)) throw new Error('会社辞書の回答シートが公開されていません');
  return parseDictionaryCsv_(text);
}

/** 前回の読み込みから一定時間たっていれば読み直す。失敗しても例外にしない */
function refreshDictionaryIfStale_() {
  const props = PropertiesService.getScriptProperties();
  const last = Number(props.getProperty(STATE_DICT_UPDATED)) || 0;
  if (Date.now() - last < DICTIONARY_LIMITS.refreshHours * 3600 * 1000) return null;
  try {
    return refreshDictionary_();
  } catch (e) {
    Logger.log('会社辞書の読み直しに失敗: ' + (e && e.message ? e.message : e));
    return { error: String(e && e.message ? e.message : e) };
  }
}

/**
 * 会社辞書を読み直し、非表示の会社辞書シートを書き換える。
 * 戻り値: { count } か { skipped, reason }。通信の失敗は例外。
 */
function refreshDictionary_() {
  const settings = readSettings_();
  if (!settings.dictionary.sheetId) return { skipped: true, reason: '設定シートの「' + SETTING_KEYS.dictSheetId + '」が空です' };
  // 失敗しても10分ごとに通信し続けないよう、試した時刻を先に残す
  PropertiesService.getScriptProperties().setProperty(STATE_DICT_UPDATED, String(Date.now()));
  const list = buildDictionaryList_(fetchDictionaryPosts_(settings.dictionary.sheetId));
  writeDictionarySheet_(list);
  return { count: list.length };
}

/** 非表示の会社辞書シートを返す(なければ作って隠す) */
function ensureDictionarySheet_() {
  const ss = ss_();
  let sh = ss.getSheetByName(SHEET_DICTIONARY);
  if (!sh) {
    sh = ss.insertSheet(SHEET_DICTIONARY);
    sh.setFrozenRows(1);
  }
  // 見出しは毎回そろえる(列を足した版にも追従するため)
  const header = sh.getRange(1, 1, 1, DICTIONARY_SHEET_HEADERS.length);
  if (header.getValues()[0].join('\t') !== DICTIONARY_SHEET_HEADERS.join('\t')) {
    header.setValues([DICTIONARY_SHEET_HEADERS]).setFontWeight('bold');
  }
  if (!sh.isSheetHidden()) sh.hideSheet();
  return sh;
}

function writeDictionarySheet_(list) {
  const sh = ensureDictionarySheet_();
  const width = DICTIONARY_SHEET_HEADERS.length;
  const last = sh.getLastRow();
  if (last > 1) sh.getRange(2, 1, last - 1, width).clearContent();
  if (!list.length) return;
  // 外から来た文字列なので、数式として解釈させない
  const rows = list.map(function (e) {
    return [e.label, e.name, e.homepage, e.icon, e.domain, e.location || ''].map(sanitizeCellText_);
  });
  sh.getRange(2, 1, rows.length, width).setValues(rows);
}

/** 非表示の会社辞書シートから一覧を読む。シートがなければ空 */
function readDictionaryList_() {
  const sh = ss_().getSheetByName(SHEET_DICTIONARY);
  if (!sh || sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, DICTIONARY_SHEET_HEADERS.length).getValues()
    .filter(function (r) { return String(r[0]).trim() && String(r[4]).trim(); })
    .map(function (r) {
      return {
        label: String(r[0]).trim(), name: String(r[1]).trim(), homepage: String(r[2]).trim(),
        icon: String(r[3]).trim(), domain: String(r[4]).trim(), location: String(r[5] || '').trim(),
      };
    });
}

/** 投稿先がフォームの送信 URL か(設定の書き間違いで、別の場所へ送らないため) */
function isFormResponseUrl_(url) {
  return /^https:\/\/docs\.google\.com\/forms\/(?:u\/\d+\/)?d\/(?:e\/)?[\w-]+\/formResponse$/.test(String(url || ''));
}

/**
 * 会社辞書に投稿する。
 * 戻り値: 'sent' / 'off'(設定でオフ、または投稿先が未設定)/ 'failed'
 */
function postToDictionary_(settings, post) {
  const d = settings.dictionary;
  const entries = parseDictionaryEntries_(d.entries);
  if (!d.postEnabled || !isFormResponseUrl_(d.postUrl) || !entries) return 'off';
  try {
    const res = UrlFetchApp.fetch(d.postUrl, {
      method: 'post',
      payload: buildDictionaryPayload_(entries, post),
      muteHttpExceptions: true,
      followRedirects: false,
    });
    const code = res.getResponseCode();
    return code >= 200 && code < 400 ? 'sent' : 'failed';
  } catch (e) {
    Logger.log('会社辞書への投稿に失敗: ' + (e && e.message ? e.message : e));
    return 'failed';
  }
}
