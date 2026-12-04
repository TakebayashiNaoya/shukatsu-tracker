/**
 * SpreadsheetApp に触る唯一の層。
 * 列は見出しの名前で探す(利用者が列を足したり並べ替えたりしても動くように)。
 */

/**
 * このトラッカーのスプレッドシート。
 * シートから動くとき(メニュー・トリガー)は開いているシート、Web アプリから動くときは初期設定で保存した ID で開く。
 */
function ss_() {
  const active = SpreadsheetApp.getActiveSpreadsheet();
  if (active) return active;
  const id = PropertiesService.getScriptProperties().getProperty(STATE_SSID);
  if (!id) throw new Error('初期設定がまだです。シートのメニュー「就活トラッカー > 初期設定」を実行してください。');
  return SpreadsheetApp.openById(id);
}

/** シートを返す。なければ例外(同期の途中で削除へ進ませないため) */
function getSheet_(name) {
  const sh = ss_().getSheetByName(name);
  if (!sh) throw new Error('「' + name + '」シートが見つかりません。メニューの「書式と入力規則を直す」で作り直してください。');
  return sh;
}

/**
 * シートを読み込む。
 * 戻り値: { sheet, headers, col: { 見出し: 0始まりの列番号 }, rows: [{ row: 行番号, values, notes, formats }] }
 * required の見出しが欠けているか、見出しが重複していたら例外。
 */
function readTable_(sheet, required) {
  const range = sheet.getDataRange();
  const values = range.getValues();
  const notes = range.getNotes();
  const formats = range.getNumberFormats();
  const formulas = range.getFormulas();
  const headers = (values[0] || []).map(function (h) { return String(h).trim(); });
  const col = {};
  const dup = [];
  headers.forEach(function (h, i) {
    if (!h) return;
    if (col[h] !== undefined) dup.push(h);
    else col[h] = i;
  });
  if (dup.length) throw new Error('「' + sheet.getName() + '」シートで見出しが重複しています: ' + dup.join(', '));
  const missing = (required || []).filter(function (h) { return col[h] === undefined; });
  if (missing.length) throw new Error('「' + sheet.getName() + '」シートに見出しがありません: ' + missing.join(', '));
  const rows = [];
  for (let r = 1; r < values.length; r++) {
    rows.push({ row: r + 1, values: values[r], notes: notes[r], formats: formats[r], formulas: formulas[r] });
  }
  return { sheet: sheet, headers: headers, col: col, rows: rows };
}

/** 行の、ある見出しのセルの値 */
function cellValue_(table, rowObj, header) {
  const c = table.col[header];
  return c === undefined ? '' : rowObj.values[c];
}

function cellText_(table, rowObj, header) {
  const v = cellValue_(table, rowObj, header);
  return v === null || v === undefined ? '' : String(v).trim();
}

/** ID 以外のどこかに値がある行か */
function isFilledRow_(table, rowObj) {
  const idCol = table.col[HEADER_ID];
  return rowObj.values.some(function (v, i) { return i !== idCol && v !== '' && v !== null; });
}

/**
 * 日時のセルを DT({ date, time })にする。
 * 終日か時刻つきかは、値ではなくセルの表示形式に「h」を含むかで判断する(0:00 ちょうどを区別するため)。
 * Date でない値(数値や文字列)は日時として扱わず、warnings に積んで null を返す。
 */
function cellDt_(table, rowObj, header, warnings, label) {
  const c = table.col[header];
  if (c === undefined) return null;
  const v = rowObj.values[c];
  if (v === '' || v === null || v === undefined) return null;
  if (Object.prototype.toString.call(v) !== '[object Date]' || isNaN(v.getTime())) {
    if (warnings) warnings.push(label + 'の「' + header + '」が日付として読めません(' + v + ')');
    return null;
  }
  const format = String(rowObj.formats[c] || '');
  const hasTime = /h/i.test(format.replace(/"[^"]*"/g, ''));
  return {
    date: Utilities.formatDate(v, TZ, 'yyyy-MM-dd'),
    time: hasTime ? Utilities.formatDate(v, TZ, 'HH:mm') : null,
  };
}

function cellNote_(table, rowObj, header) {
  const c = table.col[header];
  return c === undefined ? '' : String(rowObj.notes[c] || '');
}

/**
 * 値のある行に ID を振る。空の ID と、上の行と重複した ID(行ごとコピーした場合)を採番し直す。
 * 変更があったときだけ ID 列をまとめて書き込む。戻り値: 振り直した件数
 */
function ensureIds_(table) {
  const c = table.col[HEADER_ID];
  if (c === undefined) throw new Error('「' + table.sheet.getName() + '」シートに ID 列がありません');
  const seen = {};
  let changed = 0;
  const column = table.rows.map(function (r) {
    let id = String(r.values[c] || '').trim();
    if (!isFilledRow_(table, r)) return [id];
    if (!id || seen[id]) {
      do { id = Utilities.getUuid().replace(/-/g, '').slice(0, 8); } while (seen[id]);
      r.values[c] = id;
      changed++;
    }
    seen[id] = true;
    return [id];
  });
  if (changed && column.length) {
    table.sheet.getRange(2, c + 1, column.length, 1).setValues(column);
  }
  return changed;
}

// ================================================================
//  設定シート(A列 = 項目名、B列 = 値)
// ================================================================

function readSettingsMap_() {
  const sh = getSheet_(SHEET_SETTINGS);
  const values = sh.getRange(1, 1, Math.max(sh.getLastRow(), 1), 2).getValues();
  const map = {};
  values.forEach(function (row, i) {
    const key = String(row[0] || '').trim();
    if (key) map[key] = { value: row[1], row: i + 1 };
  });
  return map;
}

function settingValue_(map, keyName, fallback) {
  const e = map[keyName];
  if (!e || e.value === '' || e.value === null || e.value === undefined) return fallback;
  return e.value;
}

/** 同期に使う設定をまとめて返す */
function readSettings_() {
  const m = readSettingsMap_();
  const bool = function (v, d) {
    if (v === true || v === false) return v;
    if (v === undefined || v === null || v === '') return d;
    return /^(true|オン|on|1|はい)$/i.test(String(v).trim());
  };
  const num = function (v, d) { const n = Number(v); return isFinite(n) && n > 0 ? n : d; };
  return {
    calendarId: String(settingValue_(m, SETTING_KEYS.calendarId, '')).trim(),
    sync: {
      durationMinutes: num(settingValue_(m, SETTING_KEYS.durationMinutes, ''), DEFAULTS.durationMinutes),
      deadlineLeadMinutes: DEFAULTS.deadlineLeadMinutes,
      notifyEnabled: bool(settingValue_(m, SETTING_KEYS.notifyEnabled, ''), DEFAULTS.notifyEnabled),
      notifyHour: Math.min(23, num(settingValue_(m, SETTING_KEYS.notifyHour, ''), DEFAULTS.notifyHour)),
    },
    dictionary: {
      sheetId: String(settingValue_(m, SETTING_KEYS.dictSheetId, '')).trim(),
      postUrl: String(settingValue_(m, SETTING_KEYS.dictPostUrl, '')).trim(),
      entries: String(settingValue_(m, SETTING_KEYS.dictEntries, '')).trim(),
      postEnabled: bool(settingValue_(m, SETTING_KEYS.dictPostEnabled, ''), true),
    },
    versionState: String(settingValue_(m, SETTING_KEYS.versionState, VERSION_ACTIVE)).trim(),
  };
}

/** 設定シートの値を書く。値が変わらないときは書かない(10分ごとの同期で無駄な編集を残さないため) */
function writeSetting_(keyName, value) {
  const sh = getSheet_(SHEET_SETTINGS);
  const m = readSettingsMap_();
  const e = m[keyName];
  if (e) {
    if (String(e.value) === String(value)) return;
    sh.getRange(e.row, 2).setValue(value);
  } else {
    sh.appendRow([keyName, value]);
  }
}

// ================================================================
//  同期用にシートを読む
// ================================================================

/**
 * 会社・本選考・インターン・説明会のシートを読み、予定のあるべき姿を組み立てる。
 * 戻り値: { desired: { key: event }, warnings: [] }
 */
function collectDesiredEvents_(settings) {
  const warnings = [];
  const desired = {};

  // 会社(マイページ URL を企業名で引く)
  const companies = readTable_(getSheet_(SHEET_COMPANY), [COMPANY_HEADERS.id, COMPANY_HEADERS.name, COMPANY_HEADERS.mypage]);
  const mypageByName = {};
  companies.rows.forEach(function (r) {
    const name = cellText_(companies, r, COMPANY_HEADERS.name).replace(/^'/, '');
    if (name) mypageByName[name] = cellText_(companies, r, COMPANY_HEADERS.mypage);
  });

  [KIND_SELECTION, KIND_INTERN].forEach(function (kind) {
    const sheetName = kind === KIND_INTERN ? SHEET_INTERN : SHEET_SELECTION;
    const displayNames = stepDisplayNames_(kind);
    const required = [APPLICATION_HEADERS.id, APPLICATION_HEADERS.company, APPLICATION_HEADERS.targets, APPLICATION_HEADERS.result];
    const table = readTable_(getSheet_(sheetName), required);
    ensureIds_(table);
    table.rows.forEach(function (r) {
      const company = cellText_(table, r, APPLICATION_HEADERS.company);
      if (!company) return;
      const round = cellText_(table, r, APPLICATION_HEADERS.round);
      const label = sheetName + 'の「' + company + (round ? '(' + round + ')' : '') + '」';
      const steps = {};
      KIND_STEPS[kind].forEach(function (slot) {
        const header = displayNames[slot];
        const dt = cellDt_(table, r, header, warnings, label);
        if (dt) steps[slot] = { dt: dt, memo: cellNote_(table, r, header) };
      });
      // 受付終了は「埋まり次第」などの文字も入れられる(警告にせず、予定の説明欄に書く)
      const recvEnd = cellDt_(table, r, APPLICATION_HEADERS.recvEnd, null, label);
      const app = {
        id: cellText_(table, r, APPLICATION_HEADERS.id),
        kind: kind,
        company: company,
        round: round,
        recvStart: cellDt_(table, r, APPLICATION_HEADERS.recvStart, warnings, label),
        recvEnd: recvEnd,
        recvEndNote: recvEnd ? '' : cellText_(table, r, APPLICATION_HEADERS.recvEnd),
        targetsText: cellText_(table, r, APPLICATION_HEADERS.targets),
        result: cellText_(table, r, APPLICATION_HEADERS.result),
        steps: steps,
        periodEnd: cellDt_(table, r, STEP_DEFS.period.endHeader, warnings, label),
      };
      const built = buildApplicationEvents_(app, {
        displayNames: displayNames,
        mypageUrl: mypageByName[company] || '',
        settings: settings.sync,
      });
      Object.keys(built.events).forEach(function (k) { desired[k] = built.events[k]; });
      Array.prototype.push.apply(warnings, built.warnings);
    });
  });

  const brief = readTable_(getSheet_(SHEET_BRIEFING), [BRIEFING_HEADERS.id, BRIEFING_HEADERS.company, BRIEFING_HEADERS.start, BRIEFING_HEADERS.status]);
  ensureIds_(brief);
  brief.rows.forEach(function (r) {
    const company = cellText_(brief, r, BRIEFING_HEADERS.company);
    if (!company) return;
    const label = '説明会の「' + company + '」';
    const b = {
      id: cellText_(brief, r, BRIEFING_HEADERS.id),
      company: company,
      name: cellText_(brief, r, BRIEFING_HEADERS.name),
      start: cellDt_(brief, r, BRIEFING_HEADERS.start, warnings, label),
      end: cellDt_(brief, r, BRIEFING_HEADERS.end, warnings, label),
      format: cellText_(brief, r, BRIEFING_HEADERS.format),
      url: cellText_(brief, r, BRIEFING_HEADERS.url),
      status: cellText_(brief, r, BRIEFING_HEADERS.status),
      memo: cellText_(brief, r, BRIEFING_HEADERS.memo),
    };
    const built = buildBriefingEvents_(b, { settings: settings.sync });
    Object.keys(built.events).forEach(function (k) { desired[k] = built.events[k]; });
    Array.prototype.push.apply(warnings, built.warnings);
  });

  return { desired: desired, warnings: warnings };
}
