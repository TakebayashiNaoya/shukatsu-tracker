/**
 * 診断。問題の一覧(文字列の配列)を返す。空なら問題なし。
 */
function selfTest() {
  const problems = [];
  const ss = ss_();

  // 定数の整合
  if (ALLOWED_TRIGGER_INTERVALS.indexOf(TRIGGER_INTERVAL_MINUTES) === -1) problems.push('同期の間隔の設定が不正です');
  const runsPerDay = 1440 / TRIGGER_INTERVAL_MINUTES;
  if (runsPerDay * ASSUMED_RUN_SECONDS > DAILY_TRIGGER_BUDGET_SEC) problems.push('同期の間隔が短すぎて、1日のトリガーの実行時間を超えるおそれがあります');
  if (MAP_PREFIX.lastIndexOf(STATE_PREFIX, 0) === 0 || STATE_PREFIX.lastIndexOf(MAP_PREFIX, 0) === 0) problems.push('対応表と状態のキーの接頭辞が衝突しています');
  Object.keys(KIND_STEPS).forEach(function (kind) {
    const slots = KIND_STEPS[kind];
    if (slots.length !== Object.keys(slots.reduce(function (o, s) { o[s] = 1; return o; }, {})).length) problems.push(kind + 'のステップが重複しています');
  });

  if (ss.getSpreadsheetTimeZone() !== TZ) problems.push('シートのタイムゾーンが ' + ss.getSpreadsheetTimeZone() + ' です(初期設定で直ります)');

  // シートと見出し
  const required = {};
  required[SHEET_COMPANY] = [COMPANY_HEADERS.id, COMPANY_HEADERS.name, COMPANY_HEADERS.mypage];
  required[SHEET_SELECTION] = [APPLICATION_HEADERS.id, APPLICATION_HEADERS.company, APPLICATION_HEADERS.targets, APPLICATION_HEADERS.result];
  required[SHEET_INTERN] = required[SHEET_SELECTION].concat([STEP_DEFS.period.endHeader]);
  required[SHEET_BRIEFING] = [BRIEFING_HEADERS.id, BRIEFING_HEADERS.company, BRIEFING_HEADERS.start, BRIEFING_HEADERS.status];
  let settings = null;
  try { settings = readSettings_(); } catch (e) { problems.push(String(e.message || e)); }
  Object.keys(required).forEach(function (name) {
    try {
      const sh = getSheet_(name);
      const t = readTable_(sh, required[name]);
      if ((name === SHEET_SELECTION || name === SHEET_INTERN) && settings) {
        const kind = name === SHEET_INTERN ? KIND_INTERN : KIND_SELECTION;
        const names = stepDisplayNames_(kind);
        const missing = KIND_STEPS[kind].filter(function (slot) { return t.col[names[slot]] === undefined; })
          .map(function (slot) { return names[slot]; });
        if (missing.length) problems.push('「' + name + '」シートにステップの見出しがありません: ' + missing.join(', '));
        // 対象ステップの列は、手作業で複数選択のプルダウンにする必要がある
        const dv = sh.getRange(2, t.col[APPLICATION_HEADERS.targets] + 1).getDataValidation();
        if (!dv) problems.push('「' + name + '」シートの「対象ステップ」列にプルダウンがありません。列を選んで「データ > データの入力規則」から、範囲「設定!'
          + (kind === KIND_INTERN ? 'F' : 'D') + '2:' + (kind === KIND_INTERN ? 'F' : 'D') + (KIND_STEPS[kind].length + 1)
          + '」のプルダウンを作り、「複数選択できるようにする」をオンにしてください');
      }
    } catch (e) {
      problems.push(String(e.message || e));
    }
  });

  if (settings) {
    const d = settings.dictionary;
    if (d.postUrl && !isFormResponseUrl_(d.postUrl)) problems.push(SETTING_KEYS.dictPostUrl + 'がフォームの送信 URL(…/formResponse)ではありません');
    if (d.entries && !parseDictionaryEntries_(d.entries)) problems.push(SETTING_KEYS.dictEntries + 'は「entry.数字」を5つ(本社所在地なしなら4つ)、カンマ区切りで入れてください');
    if (!ss.getSheetByName(SHEET_DICTIONARY)) problems.push('非表示の「' + SHEET_DICTIONARY + '」シートがありません(書式と入力規則を直すで作られます)');
  }
  return problems;
}
