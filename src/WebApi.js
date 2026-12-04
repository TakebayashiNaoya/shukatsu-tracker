/**
 * スマホ用画面(Web アプリ)の入口と API。
 * google.script.run から呼ぶ関数だけ、名前の末尾に _ を付けない。
 * 保存は「ID で行を探し、変わった項目だけを書く」。書く前に WebModel.js で検証する
 * (スクリプトからの書き込みはシートの入力規則で拒否されないため)。
 * 失敗は例外で返す(画面には message が表示される)。
 */

function doGet() {
  return HtmlService.createTemplateFromFile('web/index').evaluate()
    .setTitle('就活トラッカー')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover');
}

/** HTML のテンプレートから、別のファイル(CSS・JS)を差し込む */
function include_(name) {
  return HtmlService.createHtmlOutputFromFile(name).getContent();
}

// ================================================================
//  API
// ================================================================

function apiLoad() {
  return loadAll_();
}

function apiSaveApplication(kind, input) {
  return withWriteLock_(function () {
    saveApplication_(kind, input || {});
    return loadAll_();
  });
}

function apiSaveBriefing(input) {
  return withWriteLock_(function () {
    saveBriefing_(input || {});
    return loadAll_();
  });
}

/** 戻り値: { data, notes: [トーストに出す文] } */
function apiSaveCompany(input) {
  return withWriteLock_(function () {
    const notes = saveCompany_(input || {});
    return { data: loadAll_(), notes: notes };
  });
}

/** 同期して結果を返す(上限は定期同期と同じ)。戻り値: { message, data } */
function apiSyncNow() {
  const r = runSync_({ force: false });
  let message;
  if (r.skipped) message = r.reason;
  else {
    message = (r.breakerTripped ? '安全装置で止めました' : r.interrupted ? '途中で中断しました(もう一度押すと続きから)' : '同期しました')
      + ': 新規 ' + r.created + ' / 更新 ' + r.updated + ' / 削除 ' + r.removed;
    if (r.warnings && r.warnings.length) message += '\n警告: ' + r.warnings.slice(0, 5).join(' / ');
  }
  return { message: message, data: loadAll_() };
}

/** 同期と同時に書かないよう、スクリプトのロックを取ってから書く */
function withWriteLock_(fn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) throw new Error('同期の途中のため保存できませんでした。少し待ってから、もう一度保存してください。');
  try { return fn(); } finally { lock.releaseLock(); }
}

// ================================================================
//  読み込み
// ================================================================

function nowInput_() {
  return Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd'T'HH:mm");
}

function loadAll_() {
  const now = nowInput_();
  const companies = readCompaniesForWeb_();
  const kinds = {};
  [KIND_SELECTION, KIND_INTERN].forEach(function (kind) {
    kinds[kind] = {
      steps: KIND_STEPS[kind].map(function (slot) {
        return { slot: slot, name: STEP_DEFS[slot].name, endName: STEP_DEFS[slot].endHeader || '', noEvent: !!STEP_DEFS[slot].noEvent };
      }),
      defaultTargets: [], // 新しい応募は対象ステップ空欄(フロー未確定)から始める
      apps: readApplicationsForWeb_(kind, now),
    };
  });
  let syncStatus = '';
  try { syncStatus = String(settingValue_(readSettingsMap_(), SETTING_KEYS.syncStatus, '')); } catch (e) { /* 表示できなくてもよい */ }
  return {
    now: now,
    companies: companies,
    kinds: kinds,
    briefings: readBriefingsForWeb_(now),
    dictionary: readDictionaryList_().map(function (e) { return e.label; }),
    roundValues: ROUND_VALUES,
    resultValues: RESULT_VALUES,
    briefingStatusValues: BRIEFING_STATUS_VALUES,
    syncStatus: syncStatus,
  };
}

function readCompaniesForWeb_() {
  const H = COMPANY_HEADERS;
  const t = readTable_(getSheet_(SHEET_COMPANY), [H.id, H.name, H.homepage]);
  ensureIds_(t);
  return t.rows.filter(function (r) { return cellText_(t, r, H.name); }).map(function (r) {
    // アイコンの列は任意(消した利用者もいる)
    const formula = t.col[H.icon] !== undefined && r.formulas ? r.formulas[t.col[H.icon]] : '';
    return {
      id: cellText_(t, r, H.id),
      name: cellText_(t, r, H.name),
      icon: formula ? extractImageUrl_(formula) : '',
      homepage: cellText_(t, r, H.homepage),
      mypage: cellText_(t, r, H.mypage),
      loginId: cellText_(t, r, H.loginId),
      priority: cellText_(t, r, H.priority),
      location: cellText_(t, r, H.location),
      memo: cellText_(t, r, H.memo),
    };
  }).sort(function (a, b) { return a.name.localeCompare(b.name, 'ja'); });
}

function applicationSheetName_(kind) {
  if (kind === KIND_SELECTION) return SHEET_SELECTION;
  if (kind === KIND_INTERN) return SHEET_INTERN;
  throw new Error('種別が正しくありません: ' + kind);
}

function readApplicationsForWeb_(kind, now) {
  const A = APPLICATION_HEADERS;
  const t = readTable_(getSheet_(applicationSheetName_(kind)), [A.id, A.company, A.targets, A.result]);
  ensureIds_(t);
  const names = stepDisplayNames_(kind);
  const list = [];
  t.rows.forEach(function (r) {
    const company = cellText_(t, r, A.company);
    if (!company) return;
    const targets = effectiveTargetSlots_(kind, cellText_(t, r, A.targets), names);
    const steps = {};
    const stepAt = {};
    KIND_STEPS[kind].forEach(function (slot) {
      const dt = cellDt_(t, r, names[slot], null, '');
      const memo = parseMemo_(cellNote_(t, r, names[slot]));
      if (dt || memo.format || memo.url || memo.free) {
        steps[slot] = { at: dtToInput_(dt), format: memo.format, url: memo.url, memo: memo.free };
      }
      if (dt) stepAt[slot] = dtToInput_(dt);
    });
    const recvEndDt = cellDt_(t, r, A.recvEnd, null, '');
    const app = {
      id: cellText_(t, r, A.id),
      company: company,
      round: cellText_(t, r, A.round),
      job: cellText_(t, r, A.job),
      recvStart: dtToInput_(cellDt_(t, r, A.recvStart, null, '')),
      recvEnd: dtToInput_(recvEndDt),
      recvEndText: recvEndDt ? '' : cellText_(t, r, A.recvEnd),
      targets: KIND_STEPS[kind].filter(function (s) { return targets[s]; }),
      steps: steps,
      periodEnd: dtToInput_(cellDt_(t, r, STEP_DEFS.period.endHeader, null, '')),
      result: cellText_(t, r, A.result),
      memo: cellText_(t, r, A.memo),
    };
    app.stage = applicationStage_({ kind: kind, result: app.result, steps: stepAt });
    const items = [
      { label: '受付開始', at: app.recvStart },
      { label: '受付終了', at: app.recvEnd },
    ];
    app.targets.forEach(function (slot) {
      if (!STEP_DEFS[slot].noEvent && stepAt[slot]) items.push({ label: names[slot], at: stepAt[slot] });
    });
    app.next = nextUpcoming_(items, now);
    app.closed = RESULT_EXCLUDED.indexOf(app.result) !== -1;
    app.title = company;
    list.push(app);
  });
  return list.sort(compareListEntries_);
}

function readBriefingsForWeb_(now) {
  const B = BRIEFING_HEADERS;
  const t = readTable_(getSheet_(SHEET_BRIEFING), [B.id, B.company, B.start, B.status]);
  ensureIds_(t);
  const list = [];
  t.rows.forEach(function (r) {
    const company = cellText_(t, r, B.company);
    if (!company) return;
    const b = {
      id: cellText_(t, r, B.id),
      company: company,
      name: cellText_(t, r, B.name),
      start: dtToInput_(cellDt_(t, r, B.start, null, '')),
      end: dtToInput_(cellDt_(t, r, B.end, null, '')),
      format: cellText_(t, r, B.format),
      url: cellText_(t, r, B.url),
      status: cellText_(t, r, B.status),
      memo: cellText_(t, r, B.memo),
    };
    b.next = nextUpcoming_([{ label: b.name || '説明会', at: b.start }], now);
    b.closed = BRIEFING_STATUS_SYNCED.indexOf(b.status || '予約前') === -1;
    b.title = company;
    list.push(b);
  });
  return list.sort(compareListEntries_);
}

// ================================================================
//  書き込み(変わった項目だけを書く)
// ================================================================

function findRowById_(t, id) {
  const c = t.col[HEADER_ID];
  for (let i = 0; i < t.rows.length; i++) if (String(t.rows[i].values[c]).trim() === id) return t.rows[i];
  return null;
}

/** 追記する行番号(値のある最後の行の次) */
function nextEmptyRow_(t) {
  let last = 1;
  t.rows.forEach(function (r) { if (isFilledRow_(t, r) || String(r.values[t.col[HEADER_ID]] || '').trim()) last = r.row; });
  return last + 1;
}

function newRowId_(t) {
  const used = {};
  t.rows.forEach(function (r) { used[String(r.values[t.col[HEADER_ID]]).trim()] = true; });
  let id;
  do { id = Utilities.getUuid().replace(/-/g, '').slice(0, 8); } while (used[id]);
  return id;
}

/**
 * 1行への書き込みをまとめる。rowObj が null なら新しい行(すべて書く)。
 * 戻り値の text / dt / note で書き、変わらないセルには触らない。
 */
function rowWriter_(sheet, t, rowObj, rowNumber) {
  const col = function (header) {
    if (t.col[header] === undefined) throw new Error('「' + sheet.getName() + '」シートに見出し「' + header + '」がありません');
    return t.col[header] + 1;
  };
  return {
    text: function (header, value) {
      if (t.col[header] === undefined && !value) return;
      const v = String(value === null || value === undefined ? '' : value);
      if (rowObj && cellText_(t, rowObj, header) === v.trim()) return;
      sheet.getRange(rowNumber, col(header)).setValue(sanitizeCellText_(v));
    },
    dt: function (header, dt) {
      if (t.col[header] === undefined && !dt) return;
      if (rowObj) {
        const cur = cellDt_(t, rowObj, header, null, '');
        const curText = cellText_(t, rowObj, header);
        if (!dt && !curText) return;
        if (dt && cur && cur.date === dt.date && cur.time === dt.time) return;
      } else if (!dt) return;
      const range = sheet.getRange(rowNumber, col(header));
      if (!dt) { range.clearContent(); return; }
      range.setValue(dtToDate_(dt)).setNumberFormat(dt.time ? 'yyyy/mm/dd h:mm' : 'yyyy/mm/dd');
    },
    note: function (header, text) {
      if (t.col[header] === undefined) return;
      const v = String(text || '');
      if (rowObj ? cellNote_(t, rowObj, header) === v : !v) return;
      sheet.getRange(rowNumber, col(header)).setNote(v);
    },
  };
}

/** DT → 日本時間のその日時を表す Date */
function dtToDate_(dt) {
  const p = dt.date.split('-').map(Number);
  const hm = dt.time ? dt.time.split(':').map(Number) : [0, 0];
  return new Date(Date.UTC(p[0], p[1] - 1, p[2], hm[0] - 9, hm[1]));
}

/** ID で行を探すか、新しい行を用意する。戻り値: { rowObj, rowNumber } */
function locateRow_(sheet, t, id) {
  if (id) {
    const rowObj = findRowById_(t, id);
    if (!rowObj) throw new Error('この行が見つかりません。シートで削除されたかもしれません。画面を読み直してください。');
    return { rowObj: rowObj, rowNumber: rowObj.row };
  }
  const rowNumber = nextEmptyRow_(t);
  sheet.getRange(rowNumber, t.col[HEADER_ID] + 1).setValue(newRowId_(t));
  return { rowObj: null, rowNumber: rowNumber };
}

function saveApplication_(kind, input) {
  const A = APPLICATION_HEADERS;
  const companies = readCompaniesForWeb_();
  const v = validateApplicationInput_(kind, input, { companyNames: companies.map(function (c) { return c.name; }) });
  if (v.errors.length) throw new Error(v.errors.join('\n'));
  const app = v.app;
  const sheet = getSheet_(applicationSheetName_(kind));
  const t = readTable_(sheet, [A.id, A.company, A.targets, A.result]);
  const loc = locateRow_(sheet, t, app.id);
  const w = rowWriter_(sheet, t, loc.rowObj, loc.rowNumber);
  w.text(A.company, app.company);
  w.text(A.round, app.round);
  w.text(A.job, app.job);
  w.dt(A.recvStart, app.recvStart);
  if (app.recvEnd) w.dt(A.recvEnd, app.recvEnd);
  else w.text(A.recvEnd, app.recvEndText);
  w.text(A.targets, app.targetsText);
  const names = stepDisplayNames_(kind);
  const targeted = effectiveTargetSlots_(kind, app.targetsText, names);
  // 対象のステップだけを書く(対象ステップが空欄なら全ステップ)。対象から外したステップの日付は、シートでの操作と同じく残す(灰色になり、予定にはならない)
  KIND_STEPS[kind].forEach(function (slot) {
    if (!targeted[slot]) return;
    const st = app.steps[slot] || { dt: null, memo: '' };
    w.dt(names[slot], st.dt);
    w.note(names[slot], st.memo);
    if (STEP_DEFS[slot].endHeader) w.dt(STEP_DEFS[slot].endHeader, app.periodEnd);
  });
  w.text(A.result, app.result);
  w.text(A.memo, app.memo);
}

function saveBriefing_(input) {
  const B = BRIEFING_HEADERS;
  const companies = readCompaniesForWeb_();
  const v = validateBriefingInput_(input, { companyNames: companies.map(function (c) { return c.name; }) });
  if (v.errors.length) throw new Error(v.errors.join('\n'));
  const b = v.briefing;
  const sheet = getSheet_(SHEET_BRIEFING);
  const t = readTable_(sheet, [B.id, B.company, B.start, B.status]);
  const loc = locateRow_(sheet, t, b.id);
  const w = rowWriter_(sheet, t, loc.rowObj, loc.rowNumber);
  w.text(B.company, b.company);
  w.text(B.name, b.name);
  w.dt(B.start, b.start);
  w.dt(B.end, b.end);
  w.text(B.format, b.format);
  w.text(B.url, b.url);
  w.text(B.status, b.status);
  w.text(B.memo, b.memo);
}

/** 会社を保存し、企業HP・辞書からの自動入力と辞書への投稿を行う。戻り値: トーストに出す文 */
function saveCompany_(input) {
  const H = COMPANY_HEADERS;
  const sheet = getSheet_(SHEET_COMPANY);
  const required = [H.id, H.name, H.homepage];
  const t = readTable_(sheet, required);
  const existing = readCompaniesForWeb_();
  const v = validateCompanyInput_(input, { companies: existing });
  if (v.errors.length) throw new Error(v.errors.join('\n'));
  const c = v.company;
  const loc = locateRow_(sheet, t, c.id);
  const before = loc.rowObj;
  const oldName = before ? cellText_(t, before, H.name) : '';
  const edited = {
    name: !before || oldName !== c.name,
    homepage: !before ? !!c.homepage : cellText_(t, before, H.homepage) !== c.homepage,
    icon: false,
    location: !before ? !!c.location : cellText_(t, before, H.location) !== c.location,
  };
  const w = rowWriter_(sheet, t, before, loc.rowNumber);
  w.text(H.name, c.name);
  w.text(H.homepage, c.homepage);
  w.text(H.mypage, c.mypage);
  w.text(H.loginId, c.loginId);
  w.text(H.priority, c.priority);
  w.text(H.location, c.location);
  w.text(H.memo, c.memo);

  // 企業名を変えたら、応募と説明会の「会社」も新しい名前にそろえる(参照が切れないように)
  if (before && oldName && oldName !== c.name) renameCompanyReferences_(oldName, c.name);

  // 書いた値で読み直し、空欄を埋める
  const t2 = readTable_(sheet, required);
  const rowObj = t2.rows[loc.rowNumber - 2];
  if (!rowObj) return [];
  const ctx = newCompanyContext_();
  processCompanyRow_(sheet, t2, rowObj, edited, ctx);
  return companyContextNotes_(ctx);
}

function renameCompanyReferences_(oldName, newName) {
  [SHEET_SELECTION, SHEET_INTERN, SHEET_BRIEFING].forEach(function (name) {
    const t = readTable_(getSheet_(name), [APPLICATION_HEADERS.company]);
    const c = t.col[APPLICATION_HEADERS.company];
    let changed = false;
    const column = t.rows.map(function (r) {
      if (String(r.values[c]).trim() === oldName) { changed = true; return [sanitizeCellText_(newName)]; }
      return [r.values[c]];
    });
    if (changed) t.sheet.getRange(2, c + 1, column.length, 1).setValues(column);
  });
}
