/**
 * メニュー、初期設定、シートの作成と書式・入力規則。
 */

function onOpen() {
  SpreadsheetApp.getUi().createMenu('就活トラッカー')
    .addItem('初期設定', 'menuInitialSetup')
    .addSeparator()
    .addItem('今すぐ同期', 'menuSyncNow')
    .addItem('全件を再同期', 'menuForceSync')
    .addItem('会社辞書を読み直す', 'menuRefreshDictionary')
    .addItem('会社を五十音順に並べ替え', 'menuSortCompanies')
    .addItem('同期を止める', 'menuStopSync')
    .addItem('同期を再開', 'menuResumeSync')
    .addSeparator()
    .addItem('書式と入力規則を直す', 'menuApplyFormatting')
    .addItem('診断', 'menuDiagnose')
    .addToUi();
}

// ================================================================
//  メニュー
// ================================================================

function menuSyncNow() { syncWithConfirm_(false); }

function menuForceSync() {
  const ui = SpreadsheetApp.getUi();
  const ok = ui.alert('全件を再同期',
    'カレンダーの予定を全部読み直し、シートの内容で上書きします。カレンダー側で手で動かした予定も元に戻ります。続けますか?',
    ui.ButtonSet.OK_CANCEL);
  if (ok !== ui.Button.OK) return;
  syncWithConfirm_(true);
}

function menuRefreshDictionary() {
  const ui = SpreadsheetApp.getUi();
  try {
    const r = refreshDictionary_();
    ui.alert(r.skipped ? r.reason : '会社辞書を読み直しました(' + r.count + ' 社)。会社シートの企業名のプルダウンから選べます。');
  } catch (e) {
    ui.alert('会社辞書を読めませんでした: ' + (e && e.message ? e.message : e) + '\n(辞書なしでも、企業HPからの自動入力と手入力は使えます)');
  }
}

/**
 * 会社シートを企業名の順(英字 → かな → 漢字)に並べ替える。
 * 隠れている ID 列を含めて行ごと動かす(シートの並べ替えで ID 列を選び忘れると、行と ID がずれるため)。
 * 応募シートの会社のプルダウンは会社シートの並びで出るので、こちらも同じ順になる。
 */
function menuSortCompanies() {
  const sheet = getSheet_(SHEET_COMPANY);
  const t = readTable_(sheet, [COMPANY_HEADERS.id, COMPANY_HEADERS.name]);
  const last = sheet.getLastRow();
  if (last >= 3) {
    sheet.getRange(2, 1, last - 1, sheet.getLastColumn()).sort({ column: t.col[COMPANY_HEADERS.name] + 1, ascending: true });
  }
  SpreadsheetApp.getUi().alert('会社を企業名の順に並べ替えました。\n漢字の企業名は読みの順にならず後ろに並ぶので、気になる場合はカタカナで書いてください。');
}

function menuStopSync() {
  stopTrigger();
  SpreadsheetApp.getUi().alert('定期同期を止めました。再開するときはメニューの「同期を再開」を押してください。');
}

function menuResumeSync() {
  resetBreaker();
  setupTrigger();
  SpreadsheetApp.getUi().alert('定期同期を再開しました(' + TRIGGER_INTERVAL_MINUTES + '分ごと)。');
}

function menuApplyFormatting() {
  ensureSheets_();
  applyFormatting_();
  const problems = selfTest();
  SpreadsheetApp.getUi().alert('書式と入力規則を直しました。' + (problems.length ? '\n\n残っている問題:\n・' + problems.join('\n・') : ''));
}

function menuDiagnose() {
  const problems = selfTest();
  const triggers = listTriggers();
  SpreadsheetApp.getUi().alert('診断',
    (problems.length ? '問題があります:\n・' + problems.join('\n・') : '問題は見つかりませんでした。')
    + '\n\n動いているトリガー: ' + (triggers.length ? triggers.join(', ') : 'なし'),
    SpreadsheetApp.getUi().ButtonSet.OK);
}

/**
 * 手動の同期。作成・削除の件数が上限を超えそうなら、件数を見せて確認を取り、その回だけ上限を上げる。
 * (初回の一括入力や移行の直後に、安全装置が誤って止めないようにするため)
 */
function syncWithConfirm_(force) {
  const ui = SpreadsheetApp.getUi();
  const props = PropertiesService.getScriptProperties();
  const settings = readSettings_();
  const counts = planCounts_(collectDesiredEvents_(settings).desired, props);
  const opts = { force: force };
  if (counts.creates > MAX_CREATES_PER_RUN || counts.deletes > MAX_DELETES_PER_RUN) {
    const msg = '予定を最大 ' + counts.creates + ' 件作成し、' + counts.deletes + ' 件削除します。'
      + (counts.mapEmpty ? '\n(初回や対応表の作り直しでは、既存の予定を引き継ぐので実際の作成は少なくなります)' : '')
      + '\n続けますか?';
    if (ui.alert('件数の確認', msg, ui.ButtonSet.OK_CANCEL) !== ui.Button.OK) return;
    opts.maxCreates = Math.max(MAX_CREATES_PER_RUN, counts.creates);
    opts.maxDeletes = Math.max(MAX_DELETES_PER_RUN, counts.deletes);
  }
  const r = runSync_(opts);
  if (r.skipped) { ui.alert(r.reason); return; }
  ui.alert('同期' + (r.breakerTripped ? 'を安全装置で止めました' : r.interrupted ? 'を途中で中断しました(もう一度押すと続きから)' : 'が完了しました'),
    '新規 ' + r.created + ' / 更新 ' + r.updated + ' / 引き継ぎ ' + r.adopted + ' / 削除 ' + r.removed + ' / 変更なし ' + r.unchanged
    + (r.warnings && r.warnings.length ? '\n\n警告(予定にしなかったもの):\n・' + r.warnings.slice(0, 15).join('\n・')
      + (r.warnings.length > 15 ? '\n…ほか ' + (r.warnings.length - 15) + ' 件' : '') : ''),
    ui.ButtonSet.OK);
}

// ================================================================
//  初期設定(何度実行しても同じ結果になる)
// ================================================================

function menuInitialSetup() {
  const ui = SpreadsheetApp.getUi();
  const ss = ss_();
  const props = PropertiesService.getScriptProperties();

  // 1. コピーした直後なら、元のシートの対応表と状態を消す
  const copied = props.getProperty(STATE_SSID) !== ss.getId();
  if (copied) {
    const all = props.getProperties();
    Object.keys(all).forEach(function (k) {
      if (isMapKey_(k) || k.lastIndexOf(STATE_PREFIX, 0) === 0) props.deleteProperty(k);
    });
  }

  // 1-2. タイムゾーンと地域設定を日本にそろえる
  ss.setSpreadsheetTimeZone(TZ);
  ss.setSpreadsheetLocale('ja_JP');

  // シートと書式
  ensureSheets_();
  applyFormatting_();

  // 2. カレンダー: 設定のIDが開ければそのまま使い、なければ作る。
  // コピーした直後は、設定にあるのはコピー元のカレンダーとスマホ用URLなので使わない
  // (同じアカウントでコピーするとコピー元のカレンダーも開けてしまい、2つのシートが同じカレンダーに書くため)
  if (copied) {
    writeSetting_(SETTING_KEYS.calendarId, '');
    writeSetting_(SETTING_KEYS.webAppUrl, '');
  }
  const settings = readSettings_();
  let calendarId = settings.calendarId;
  if (!calendarExists_(calendarId)) {
    const cal = Calendar.Calendars.insert({ summary: '就活トラッカー', timeZone: TZ });
    calendarId = cal.id;
    writeSetting_(SETTING_KEYS.calendarId, calendarId);
  }
  props.setProperty(STATE_CALENDAR_ID, calendarId);
  props.setProperty(STATE_SSID, ss.getId());
  writeSetting_(SETTING_KEYS.versionState, VERSION_ACTIVE);
  writeSetting_(SETTING_KEYS.schemaVersion, SCHEMA_VERSION);

  // 3. トリガーを作り直す
  setupTrigger();

  // 会社辞書の一覧(失敗しても初期設定は続ける)
  try { refreshDictionary_(); } catch (e) { Logger.log('会社辞書: ' + e); }

  // 4. 診断 → 初回の同期
  const problems = selfTest();
  if (problems.length) {
    ui.alert('初期設定は終わりましたが、次の問題があります:\n・' + problems.join('\n・')
      + '\n\n直したら、メニューの「今すぐ同期」を押してください。');
    return;
  }
  syncWithConfirm_(false);

  // 5. 完了の案内(スマホ用 Web アプリは保留中なので案内しない)
  ui.alert('初期設定が完了しました',
    'カレンダー「就活トラッカー」に予定が入ります(' + TRIGGER_INTERVAL_MINUTES + '分ごとに自動で同期します)。\n\n'
    + '使い方は「' + SHEET_GUIDE + '」シートにまとめてあります。',
    ui.ButtonSet.OK);
}

function calendarExists_(id) {
  if (!id) return false;
  try { Calendar.Calendars.get(id); return true; } catch (e) { return false; }
}

// ================================================================
//  シートの作成(足りないシート・見出しだけを足す。データは消さない)
// ================================================================

/** 設定シートの項目と既定値(A列・B列の並び) */
function settingDefaults_() {
  return [
    [SETTING_KEYS.calendarId, ''],
    [SETTING_KEYS.webAppUrl, ''],
    [SETTING_KEYS.notifyEnabled, true],
    [SETTING_KEYS.notifyHour, DEFAULTS.notifyHour],
    [SETTING_KEYS.durationMinutes, DEFAULTS.durationMinutes],
    [SETTING_KEYS.dictPostEnabled, true],
    [SETTING_KEYS.dictSheetId, ''],
    [SETTING_KEYS.dictPostUrl, ''],
    [SETTING_KEYS.dictEntries, ''],
    [SETTING_KEYS.syncStatus, ''],
    [SETTING_KEYS.versionState, VERSION_ACTIVE],
    [SETTING_KEYS.schemaVersion, SCHEMA_VERSION],
  ];
}

/** 応募シートの見出しの並び。実施期間の後ろには実施終了 */
function applicationHeaderRow_(kind) {
  const h = APPLICATION_HEADERS;
  const row = [h.id, h.company, h.round, h.job, h.recvStart, h.recvEnd, h.targets];
  KIND_STEPS[kind].forEach(function (slot) {
    row.push(STEP_DEFS[slot].name);
    if (STEP_DEFS[slot].endHeader) row.push(STEP_DEFS[slot].endHeader);
  });
  row.push(h.result, h.memo);
  return row;
}

/**
 * スキーマ版1のシートを版2の列にそろえる(最終面接・その他1・2・進捗・作品提出の列を消し、書類〆切を応募日にする)。
 * 列ごと消すので、対象ステップの列の複数選択のプルダウンはそのまま残る。古い見出しがなければ何もしない。
 */
function upgradeApplicationSheets_() {
  const ss = ss_();
  [SHEET_SELECTION, SHEET_INTERN].forEach(function (name) {
    const sh = ss.getSheetByName(name);
    if (!sh || sh.getLastColumn() === 0) return;
    const range = sh.getRange(1, 1, 1, sh.getLastColumn());
    const values = range.getValues()[0];
    const formulas = range.getFormulas()[0];
    for (let c = values.length - 1; c >= 0; c--) {
      const h = String(values[c]).trim();
      // その他1・2の見出しは設定を参照する数式だった(改名していれば値は別の名前になる)
      const wasRenamable = /その他[12]の名前/.test(formulas[c] || '');
      if (REMOVED_HEADERS_V2.indexOf(h) !== -1 || wasRenamable) sh.deleteColumn(c + 1);
      else if (RENAMED_HEADERS_V2[h]) sh.getRange(1, c + 1).setValue(RENAMED_HEADERS_V2[h]);
    }
    // 対象ステップのセルに残る古い名前も直す
    const t = readTable_(sh, []);
    const tc = t.col[APPLICATION_HEADERS.targets];
    if (tc === undefined || !t.rows.length) return;
    let changed = false;
    const column = t.rows.map(function (r) {
      const before = String(r.values[tc] || '');
      const after = upgradeTargetsText_(before);
      if (after !== before) changed = true;
      return [after];
    });
    if (changed) sh.getRange(2, tc + 1, column.length, 1).setValues(column);
  });
  // 設定シートの、その他1・2の名前の行
  const st = ss.getSheetByName(SHEET_SETTINGS);
  if (st && st.getLastRow() > 0) {
    const keys = st.getRange(1, 1, st.getLastRow(), 1).getValues();
    for (let r = keys.length - 1; r >= 0; r--) {
      if (/^その他[12]の名前$/.test(String(keys[r][0]).trim())) st.deleteRow(r + 1);
    }
  }
}

function ensureSheets_() {
  const ss = ss_();
  const ensure = function (name, headerRow) {
    let sh = ss.getSheetByName(name);
    if (!sh) sh = ss.insertSheet(name);
    if (headerRow && sh.getLastRow() === 0) {
      sh.getRange(1, 1, 1, headerRow.length).setValues([headerRow]);
      sh.setFrozenRows(1);
      sh.getRange(1, 1, 1, headerRow.length).setFontWeight('bold');
    }
    return sh;
  };
  upgradeApplicationSheets_();
  const c = COMPANY_HEADERS;
  // アイコンは企業名の左に置く(既存のシートでは列がなくても動く)
  ensure(SHEET_COMPANY, [c.id, c.icon, c.name, c.homepage, c.mypage, c.applyPage, c.loginId, c.priority, c.location, c.memo]);
  ensure(SHEET_SELECTION, applicationHeaderRow_(KIND_SELECTION));
  ensure(SHEET_INTERN, applicationHeaderRow_(KIND_INTERN));
  const b = BRIEFING_HEADERS;
  ensure(SHEET_BRIEFING, [b.id, b.company, b.name, b.start, b.end, b.format, b.url, b.status, b.memo]);

  // 設定シート: A・B列に項目、D列に本選考・F列にインターンのステップ一覧(対象ステップのプルダウンの範囲)
  const st = ensure(SHEET_SETTINGS, null);
  const existing = readSettingsMap_();
  settingDefaults_().forEach(function (kv) {
    if (!existing[kv[0]]) st.appendRow(kv);
  });
  writeStepList_(st, 4, KIND_SELECTION);
  writeStepList_(st, 6, KIND_INTERN);

  ensureDictionarySheet_();

  const first = ss.getSheetByName('シート1');
  if (first && first.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(first);
}

/** 設定シートの指定の列に、ステップ一覧を書く(見出し + 名前)。前の版で長かった分は消す */
function writeStepList_(sheet, column, kind) {
  const values = [['ステップ(' + kind + ')']];
  KIND_STEPS[kind].forEach(function (slot) { values.push([STEP_DEFS[slot].name]); });
  while (values.length < 15) values.push(['']);
  sheet.getRange(1, column, values.length, 1).setValues(values);
}

// ================================================================
//  書式と入力規則(対象ステップの列には触らない)
// ================================================================

function colLetter_(index0) {
  let n = index0 + 1, s = '';
  while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

function applyFormatting_() {
  const ss = ss_();
  const maxRows = 1000;

  writeGuideSheet_();

  // ID 列:非表示にするだけ。保護は付けない(並べ替えで行ごと動くたびに警告が出てしまうため)。
  // 以前の版で付けた ID 列の保護は外す
  [SHEET_COMPANY, SHEET_SELECTION, SHEET_INTERN, SHEET_BRIEFING].forEach(function (name) {
    const sh = getSheet_(name);
    sh.hideColumns(1);
    sh.getProtections(SpreadsheetApp.ProtectionType.RANGE).forEach(function (p) {
      if (p.getDescription() === 'ID') p.remove();
    });
    // 見出しの行: 書き換えると列を探せなくなるので、編集の前に確認を出す
    protectWithWarning_(sh, sh.getRange(1, 1, 1, sh.getMaxColumns()), '見出し');
    // 見出しにフィルタを付ける(▼ から並べ替え・絞り込みができる。並べ替えは行ごと動くので ID とずれない)
    if (!sh.getFilter()) sh.getRange(1, 1, sh.getMaxRows(), sh.getLastColumn()).createFilter();
  });
  // 設定シート: 項目名(A列)とステップ一覧(D〜F列)
  const settingsSheet = getSheet_(SHEET_SETTINGS);
  protectWithWarning_(settingsSheet, settingsSheet.getRange('A1:A50'), '設定の項目名');
  protectWithWarning_(settingsSheet, settingsSheet.getRange('D1:F15'), 'ステップ一覧');

  // 会社シート: 志望度
  const company = readTable_(getSheet_(SHEET_COMPANY), [COMPANY_HEADERS.priority, COMPANY_HEADERS.name]);
  getSheet_(SHEET_COMPANY).getRange(2, company.col[COMPANY_HEADERS.priority] + 1, maxRows - 1, 1).setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList(['高', '中', '低'], true).setAllowInvalid(true).build());
  const companyNameCol = colLetter_(company.col[COMPANY_HEADERS.name]);
  const csh = getSheet_(SHEET_COMPANY);
  // 企業名: 会社辞書の一覧から選べる。一覧にない名前も入れられる(警告のみ)
  csh.getRange(2, company.col[COMPANY_HEADERS.name] + 1, maxRows - 1, 1).setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInRange(ensureDictionarySheet_().getRange('A2:A'), true)
      .setAllowInvalid(true).setHelpText('一覧から選ぶと企業HPとアイコンが入ります。一覧にない会社は、そのまま名前を入れてください').build());
  // リンクの列は、長い URL が隣のセルにはみ出さないよう切って表示する
  [COMPANY_HEADERS.homepage, COMPANY_HEADERS.mypage, COMPANY_HEADERS.applyPage].forEach(function (h) {
    if (company.col[h] !== undefined) clipColumn_(csh, company.col[h], maxRows);
  });
  // アイコンの列は上下左右とも中央にそろえる
  if (company.col[COMPANY_HEADERS.icon] !== undefined) {
    csh.getRange(2, company.col[COMPANY_HEADERS.icon] + 1, maxRows - 1, 1)
      .setHorizontalAlignment('center').setVerticalAlignment('middle');
  }
  // 企業HPがあって企業名が空なら薄い黄色(手入力が必要という印)
  if (company.col[COMPANY_HEADERS.homepage] !== undefined) {
    const hpCol = colLetter_(company.col[COMPANY_HEADERS.homepage]);
    csh.setConditionalFormatRules([SpreadsheetApp.newConditionalFormatRule()
      .whenFormulaSatisfied('=AND($' + hpCol + '2<>"", $' + companyNameCol + '2="")')
      .setBackground('#fff2cc')
      .setRanges([csh.getRange(companyNameCol + '2:' + companyNameCol + maxRows)]).build()]);
  }

  [KIND_SELECTION, KIND_INTERN].forEach(function (kind) {
    const sheetName = kind === KIND_INTERN ? SHEET_INTERN : SHEET_SELECTION;
    const sh = getSheet_(sheetName);
    const t = readTable_(sh, [APPLICATION_HEADERS.company, APPLICATION_HEADERS.targets, APPLICATION_HEADERS.result]);
    const L = function (header) { return colLetter_(t.col[header]); };
    const companyCol = L(APPLICATION_HEADERS.company);
    const targetsCol = L(APPLICATION_HEADERS.targets);
    const resultCol = L(APPLICATION_HEADERS.result);
    const displayNames = stepDisplayNames_(kind);
    const stepSlots = KIND_STEPS[kind];
    const stepCols = stepSlots.map(function (slot) { return t.col[displayNames[slot]]; });
    if (stepCols.some(function (c) { return c === undefined; })) {
      throw new Error('「' + sheetName + '」シートのステップの見出しが足りません');
    }
    // ステップの列(実施終了を含む)の右端。「これより右に日付があるか」の判定に使う
    const allStepCols = stepCols.concat(stepSlots.map(function (slot) {
      const eh = STEP_DEFS[slot].endHeader;
      return eh && t.col[eh] !== undefined ? t.col[eh] : -1;
    }));
    const lastStepIndex = Math.max.apply(null, allStepCols);

    // 会社: 会社シートの企業名から選ぶ(拒否)
    sh.getRange(2, t.col[APPLICATION_HEADERS.company] + 1, maxRows - 1, 1).setDataValidation(
      SpreadsheetApp.newDataValidation().requireValueInRange(getSheet_(SHEET_COMPANY).getRange(companyNameCol + '2:' + companyNameCol), true)
        .setAllowInvalid(false).build());
    // 回: 早期・1次〜8次から選ぶ。一覧にない値も入れられる(警告のみ)
    if (t.col[APPLICATION_HEADERS.round] !== undefined) {
      sh.getRange(2, t.col[APPLICATION_HEADERS.round] + 1, maxRows - 1, 1).setDataValidation(
        SpreadsheetApp.newDataValidation().requireValueInList(ROUND_VALUES, true).setAllowInvalid(true).build());
    }
    // 合否
    sh.getRange(2, t.col[APPLICATION_HEADERS.result] + 1, maxRows - 1, 1).setDataValidation(
      SpreadsheetApp.newDataValidation().requireValueInList(RESULT_VALUES, true).setAllowInvalid(false).build());
    // ステップ日時(と実施終了)の列ごとに、色分けの条件付き書式と入力規則を付ける。
    // 色: フロー未確定で日付なし=やや濃い灰 / 対象外=灰 / 右に日付がある(通過済み)か合格=緑 / 一番右の日付で 不合格=赤・辞退=濃い灰・選考中か空=黄
    // 条件付き書式は上の規則が優先されるので、この順に並べる
    const rules = [];
    const addStepColumn = function (colIndex0, judgeHeaderRef, afterIndex0) {
      const letter = colLetter_(colIndex0);
      const range = sh.getRange(letter + '2:' + letter + maxRows);
      const isTarget = 'NOT(ISERROR(FIND(","&SUBSTITUTE(' + judgeHeaderRef + '," ","")&",", ","&SUBSTITUTE($'
        + targetsCol + '2," ","")&",")))';
      const dated = 'ISNUMBER(' + letter + '2)';
      const isLast = afterIndex0 > lastStepIndex ? 'TRUE'
        : 'COUNT($' + colLetter_(afterIndex0) + '2:$' + colLetter_(lastStepIndex) + '2)=0';
      const result = '$' + resultCol + '2';
      const rule = function (formula, color) {
        rules.push(SpreadsheetApp.newConditionalFormatRule().whenFormulaSatisfied(formula)
          .setBackground(color).setRanges([range]).build());
      };
      // 対象ステップが空欄 = フロー未確定。日付のないステップを濃いめの灰にし、日付があれば下のふつうの色分けにする
      const unconfirmed = 'TRIM($' + targetsCol + '2)=""';
      rule('=AND($' + companyCol + '2<>"", ' + unconfirmed + ', NOT(' + dated + '))', STEP_FILL.unconfirmed);
      rule('=AND($' + companyCol + '2<>"", NOT(' + unconfirmed + '), NOT(' + isTarget + '))', STEP_FILL.outside);
      rule('=AND(' + dated + ', OR(NOT(' + isLast + '), ' + result + '="合格"))', STEP_FILL.passed);
      rule('=AND(' + dated + ', ' + result + '="不合格")', STEP_FILL.rejected);
      rule('=AND(' + dated + ', ' + result + '="辞退")', STEP_FILL.declined);
      rule('=' + dated, STEP_FILL.current);
      // 「有効な日付」の規則にすると、ダブルクリックでカレンダーが出る。
      // 対象外のステップへの入力は拒否できなくなるが、灰色になり、カレンダーにも入らない
      range.setDataValidation(dateValidation_(false,
        'ダブルクリックでカレンダーから選べます。時刻は日付のあとに「 14:00」のように入れてください(対象ステップで選んだステップだけ予定になります。対象ステップが空欄なら、日付を入れたステップはすべて予定になります)'));
    };
    // 受付開始・受付終了もカレンダーで選べるようにする(受付終了は「埋まり次第」などの文字も入れられる)
    if (t.col[APPLICATION_HEADERS.recvStart] !== undefined) {
      sh.getRange(2, t.col[APPLICATION_HEADERS.recvStart] + 1, maxRows - 1, 1).setDataValidation(dateValidation_(false,
        'ダブルクリックでカレンダーから選べます'));
    }
    if (t.col[APPLICATION_HEADERS.recvEnd] !== undefined) {
      sh.getRange(2, t.col[APPLICATION_HEADERS.recvEnd] + 1, maxRows - 1, 1).setDataValidation(dateValidation_(true,
        'ダブルクリックでカレンダーから選べます。締切が決まっていなければ「埋まり次第」などと入れてもかまいません'));
    }
    // 日時の列(受付開始・受付終了・ステップ・実施終了)の幅を「0000/00/00 00:00」が収まる幅にする
    [t.col[APPLICATION_HEADERS.recvStart], t.col[APPLICATION_HEADERS.recvEnd]].concat(allStepCols)
      .forEach(function (c) { if (c !== undefined && c >= 0) sh.setColumnWidth(c + 1, DATETIME_COLUMN_WIDTH); });

    // 受付開始・受付終了の色(受付終了を過ぎた=灰 / 締切間近=オレンジ / 受付中=水色)。式は Domain.js で組み立てる
    if (t.col[APPLICATION_HEADERS.recvStart] !== undefined && t.col[APPLICATION_HEADERS.recvEnd] !== undefined) {
      const s = L(APPLICATION_HEADERS.recvStart);
      const e = L(APPLICATION_HEADERS.recvEnd);
      const ranges = [sh.getRange(s + '2:' + s + maxRows), sh.getRange(e + '2:' + e + maxRows)];
      receiptRuleFormulas_({ company: companyCol, start: s, end: e, result: resultCol }, RECV_SOON_DAYS).forEach(function (r) {
        rules.push(SpreadsheetApp.newConditionalFormatRule().whenFormulaSatisfied(r.formula)
          .setBackground(RECV_FILL[r.state]).setRanges(ranges).build());
      });
    }

    stepSlots.forEach(function (slot, i) {
      const letter = colLetter_(stepCols[i]);
      const endHeader = STEP_DEFS[slot].endHeader;
      const endCol = endHeader && t.col[endHeader] !== undefined ? t.col[endHeader] : -1;
      // 実施期間と実施終了は1つのステップとして扱う(実施終了の日付で、実施期間を通過済みにしない)
      const after = Math.max(stepCols[i], endCol) + 1;
      addStepColumn(stepCols[i], letter + '$1', after);
      if (endCol >= 0) addStepColumn(endCol, '$' + letter + '$1', after); // 実施終了は、実施期間の見出しで判定する
    });
    sh.setConditionalFormatRules(rules);
  });

  // 説明会: 会社・状況
  const brief = readTable_(getSheet_(SHEET_BRIEFING), [BRIEFING_HEADERS.company, BRIEFING_HEADERS.status, BRIEFING_HEADERS.format]);
  const bsh = getSheet_(SHEET_BRIEFING);
  bsh.getRange(2, brief.col[BRIEFING_HEADERS.company] + 1, maxRows - 1, 1).setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInRange(getSheet_(SHEET_COMPANY).getRange(companyNameCol + '2:' + companyNameCol), true)
      .setAllowInvalid(false).build());
  [BRIEFING_HEADERS.start, BRIEFING_HEADERS.end].forEach(function (h) {
    if (brief.col[h] === undefined) return;
    bsh.setColumnWidth(brief.col[h] + 1, DATETIME_COLUMN_WIDTH);
    bsh.getRange(2, brief.col[h] + 1, maxRows - 1, 1).setDataValidation(dateValidation_(false,
      'ダブルクリックでカレンダーから選べます。時刻は日付のあとに「 14:00」のように入れてください'));
  });
  if (brief.col[BRIEFING_HEADERS.url] !== undefined) clipColumn_(bsh, brief.col[BRIEFING_HEADERS.url], maxRows);
  bsh.getRange(2, brief.col[BRIEFING_HEADERS.status] + 1, maxRows - 1, 1).setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList(BRIEFING_STATUS_VALUES, true).setAllowInvalid(false).build());
  bsh.getRange(2, brief.col[BRIEFING_HEADERS.format] + 1, maxRows - 1, 1).setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList(['オンライン', '対面'], true).setAllowInvalid(true).build());
}

/** 列の2行目以降を「切り詰める」表示にする(長い文字が隣のセルにはみ出さない) */
function clipColumn_(sheet, colIndex0, maxRows) {
  sheet.getRange(2, colIndex0 + 1, maxRows - 1, 1).setWrapStrategy(SpreadsheetApp.WrapStrategy.CLIP);
}

/** 「有効な日付」の入力規則(セルをダブルクリックするとカレンダーが出る)。allowText なら日付以外も警告だけで入れられる */
function dateValidation_(allowText, help) {
  return SpreadsheetApp.newDataValidation().requireDate().setAllowInvalid(!!allowText).setHelpText(help).build();
}

/**
 * 範囲を「警告を表示」で保護する(同じ説明の保護があれば作り直さない)。
 * シートの持ち主は保護した範囲も編集できるので、禁止はできない。編集の前に確認を出すだけ。
 */
function protectWithWarning_(sheet, range, description) {
  const exists = sheet.getProtections(SpreadsheetApp.ProtectionType.RANGE)
    .some(function (p) { return p.getDescription() === description; });
  if (!exists) range.protect().setDescription(description).setWarningOnly(true);
}
