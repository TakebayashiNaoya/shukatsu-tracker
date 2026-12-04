/**
 * シート名・見出し名・ステップの定義・色・上限値などの定数。
 * GAS の API には触らない。ほかのファイルからは関数の中でだけ参照する
 * (トップレベルで参照すると、ファイルの読み込み順に依存してしまうため)。
 */

/** この版の番号と日付(CHANGELOG.md と合わせる。使い方シートの一番上に出す) */
const APP_VERSION = '1.0.0';
const APP_VERSION_DATE = '2026-12-04';

const TZ = 'Asia/Tokyo';
const TZ_OFFSET = '+09:00';

const SHEET_COMPANY = '会社';
const SHEET_SELECTION = '本選考';
const SHEET_INTERN = 'インターン';
const SHEET_BRIEFING = '説明会';
const SHEET_SETTINGS = '設定';
const SHEET_GUIDE = '使い方'; // 中身は Guide.js が毎回書き直す
const SHEET_DICTIONARY = '会社辞書'; // 非表示。会社辞書の一覧の写し(企業名のプルダウンの範囲)

const KIND_SELECTION = '本選考';
const KIND_INTERN = 'インターン';

const HEADER_ID = 'ID';

/** 会社シートの見出し */
const COMPANY_HEADERS = {
  id: 'ID',
  name: '企業名',
  icon: 'アイコン',
  homepage: '企業HP',
  mypage: 'マイページ',
  applyPage: '応募ページ', // マイページとは別の応募用ページ(ある会社だけ)
  loginId: 'ログインID',
  priority: '志望度',
  location: '本社所在地',
  memo: 'メモ',
};

/** 本選考・インターン共通の見出し(ステップ以外) */
const APPLICATION_HEADERS = {
  id: 'ID',
  company: '会社',
  round: '回',
  job: '職種',
  recvStart: '受付開始',
  recvEnd: '受付終了',
  targets: '対象ステップ',
  result: '合否',
  memo: 'メモ',
};

/** 説明会シートの見出し */
const BRIEFING_HEADERS = {
  id: 'ID',
  company: '会社',
  name: '名前',
  start: '開始',
  end: '終了',
  format: '形式',
  url: 'URL',
  status: '状況',
  memo: 'メモ',
};

/**
 * ステップの定義。slot は予定のキーに使う固定の英字で、見出しの名前が変わっても変えない。
 * noEvent: カレンダーに入れない(記録と色分けにだけ使う)
 * endHeader: 終了日を入れる別の列(実施期間の「実施終了」)
 */
const STEP_DEFS = {
  doc: { name: '応募日', noEvent: true }, // 書類・作品の締切は受付終了の予定で知らせる
  written: { name: '筆記試験' },
  practical: { name: '実技試験' },
  iv1: { name: '一次面接' },
  iv2: { name: '二次面接' },
  iv3: { name: '三次面接' },
  iv4: { name: '四次面接' },
  period: { name: '実施期間', endHeader: '実施終了' },
};

/** 種別ごとのステップの並び(シートの列の並びと同じ) */
const KIND_STEPS = {
  本選考: ['doc', 'written', 'practical', 'iv1', 'iv2', 'iv3', 'iv4'],
  インターン: ['doc', 'written', 'practical', 'iv1', 'iv2', 'period'],
};

/** 回の選択肢(一覧にない値も入れられる) */
const ROUND_VALUES = ['早期', '1次', '2次', '3次', '4次', '5次', '6次', '7次', '8次'];

const RESULT_VALUES = ['選考中', '合格', '不合格', '辞退'];
const RESULT_EXCLUDED = ['不合格', '辞退'];

const BRIEFING_STATUS_VALUES = ['予約前', '予約済', '参加済', '不参加'];
const BRIEFING_STATUS_SYNCED = ['予約前', '予約済'];

/** Google カレンダーの colorId */
const COLOR = {
  selection: '3', // ブドウ(紫)
  intern: '11',   // トマト(赤)
  briefing: '9',  // ブルーベリー(青)
  gray: '8',      // グラファイト(灰): 受付期間・締切系
};

/** 予定にかかわる既定値 */
const DEFAULTS = {
  durationMinutes: 60,
  deadlineLeadMinutes: 30, // 時刻つきの締切は「締切の30分前〜締切」の予定にする
  notifyHour: 9,           // 終日の締切を通知する前日の時刻
  notifyEnabled: true,
};

/** トリガーから呼ぶ関数の名前(stopTrigger などはこの名前で探す) */
const SYNC_HANDLER = 'syncToCalendar';
const EDIT_HANDLER = 'onEditInstalled';
const TRIGGER_INTERVAL_MINUTES = 10;
const ALLOWED_TRIGGER_INTERVALS = [1, 5, 10, 15, 30];
const DAILY_TRIGGER_BUDGET_SEC = 90 * 60;
const ASSUMED_RUN_SECONDS = 5;

/** スクリプトプロパティのキー(対応表と状態で接頭辞を分ける) */
const MAP_PREFIX = 'NMAP_';
const STATE_PREFIX = 'STATE_';
const BREAKER_TRIPS_KEY = STATE_PREFIX + 'BREAKER_TRIPS';
const STATE_SSID = STATE_PREFIX + 'SSID';
const STATE_CALENDAR_ID = STATE_PREFIX + 'CALENDAR_ID';
const STATE_DICT_UPDATED = STATE_PREFIX + 'DICT_UPDATED';

/** 予定の拡張プロパティのキー */
const TAG_KEY = 'trackerKey';

/** 安全装置 */
const MAX_CREATES_PER_RUN = 20;
const MAX_DELETES_PER_RUN = 50;
const MAX_BREAKER_TRIPS = 3;
const TIME_BUDGET_MS = 4.5 * 60 * 1000;

/** 設定シートの項目名(A列)。値は B列 */
const SETTING_KEYS = {
  calendarId: 'カレンダーID',
  webAppUrl: 'スマホ用URL',
  notifyEnabled: '前日通知',
  notifyHour: '前日通知の時刻',
  durationMinutes: '既定の長さ(分)',
  dictSheetId: '会社辞書の回答シートID',
  dictPostUrl: '会社辞書の投稿先URL',
  dictEntries: '会社辞書の項目番号',
  dictPostEnabled: '辞書に投稿する',
  syncStatus: '同期の状態',
  versionState: 'この版の状態',
  schemaVersion: 'スキーマ版',
};

/** この版の状態 */
const VERSION_ACTIVE = '利用中';
const VERSION_MIGRATED = '移行済み';
const SCHEMA_VERSION = 2;

/** スキーマ版1の列で、版2で消したもの(見出しがあれば列ごと削除する) */
const REMOVED_HEADERS_V2 = ['最終面接', 'その他1', 'その他2', '進捗', '作品提出'];
/** スキーマ版1の見出しで、版2で名前を変えたもの */
const RENAMED_HEADERS_V2 = { '書類〆切': '応募日' };

/** 日時の列の幅(ピクセル)。「0000/00/00 00:00」が収まる幅 */
const DATETIME_COLUMN_WIDTH = 120;

/** セルの色(応募シートのステップ日時) */
const STEP_FILL = {
  outside: '#d9d9d9',  // 対象外
  unconfirmed: '#999999', // フロー未確定(対象ステップが空欄)で、日付がまだないステップ
  passed: '#d9ead3',   // 通過済み・合格(緑)
  current: '#fff2cc',  // 選考中(黄)
  rejected: '#f4cccc', // 不合格(赤)
  declined: '#b7b7b7', // 辞退(濃い灰)
};

/** セルの色(応募シートの受付開始・受付終了) */
const RECV_FILL = {
  closed: '#d9d9d9', // 受付終了の日を過ぎた(灰)
  soon: '#fce5cd',   // 締切間近(オレンジ)
  open: '#cfe2f3',   // 受付中(水色)
};
/** 受付終了まで何日以内なら「締切間近」にするか */
const RECV_SOON_DAYS = 7;

/** 会社辞書の投稿の制限 */
const DICTIONARY_LIMITS = {
  nameMaxLength: 60,
  locationMaxLength: 100,
  refreshHours: 6,     // 会社辞書の一覧を読み直す間隔
  maxRowsPerEdit: 20,  // 1回の編集(貼り付け)で企業HPを取得する行数の上限
};

/** 非表示の会社辞書シートの見出し(A列の表示名が企業名のプルダウンの範囲) */
const DICTIONARY_SHEET_HEADERS = ['表示名', '企業名', '企業HP', 'アイコンURL', 'ドメイン', '本社所在地'];
