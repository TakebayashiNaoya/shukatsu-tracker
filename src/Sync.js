/**
 * シートの内容を Google カレンダーへ一方向に同期する。
 *
 * 重複を作らないための仕組み:
 *   - 予定のキーは「行ID.スロット」。予定には拡張プロパティ trackerKey=キー を付ける。
 *   - 対応表(スクリプトプロパティ NMAP_<キー> = 予定ID|ハッシュ)は速くするための写し。
 *     対応表が空のときや「全件を再同期」では、専用カレンダーの予定を全件読んで作り直す。
 *   - 対応表にないキーの予定を作る直前に、必ずカレンダーへ trackerKey で問い合わせる。
 *   - 1回の作成・削除の件数に上限を設け、連続で上限に当たったらトリガーを止める。
 */

// ================================================================
//  入口
// ================================================================

/** 時間トリガーから呼ばれる定期同期 */
function syncToCalendar() {
  const r = runSync_({ force: false });
  // 会社辞書の一覧も、ここで一定時間ごとに読み直す(シートを開いたときの onOpen は通信できないため)
  if (!r.skipped) refreshDictionaryIfStale_();
  return r;
}

/**
 * 同期の本体(シートを読み、確認をしてから syncCore_ を呼ぶ)。
 * opts: { force: 全件を再同期するか, maxCreates, maxDeletes }
 * 戻り値: 結果の要約({ skipped, reason } か syncCore_ の戻り値)
 */
function runSync_(opts) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) {
    Logger.log('前回の同期がまだ実行中のためスキップします');
    return { skipped: true, reason: '前回の同期がまだ実行中です' };
  }
  try {
    const props = PropertiesService.getScriptProperties();
    const pre = precheck_(props);
    if (pre.skip) return { skipped: true, reason: pre.reason };

    const settings = readSettings_();
    const collected = collectDesiredEvents_(settings);
    const result = syncCore_(collected.desired, pre.calendarId, props, opts || {});
    result.warnings = collected.warnings;
    writeSetting_(SETTING_KEYS.syncStatus, summarizeResult_(result));
    return result;
  } finally {
    lock.releaseLock();
  }
}

/**
 * 同期してよい状態かを確かめる(計画 4-5)。
 * - 初期設定したシートと違う(コピーした直後): 何もしない
 * - タイムゾーンが日本でない: 中止
 * - 設定シートのカレンダーIDが、初期設定で保存した値と違う: 中止
 * - この版が移行済み: 自分のトリガーを消して終わる
 */
function precheck_(props) {
  const ss = ss_();
  const savedSsid = props.getProperty(STATE_SSID);
  if (!savedSsid || savedSsid !== ss.getId()) {
    return { skip: true, reason: '初期設定がまだです(メニュー「就活トラッカー > 初期設定」を実行してください)' };
  }
  if (ss.getSpreadsheetTimeZone() !== TZ) {
    throw new Error('シートのタイムゾーンが ' + ss.getSpreadsheetTimeZone() + ' になっています。初期設定をやり直してください。');
  }
  const settings = readSettings_();
  if (settings.versionState === VERSION_MIGRATED) {
    stopTrigger();
    return { skip: true, reason: 'このシートは新しい版へ移行済みのため、同期を止めました' };
  }
  const savedCal = props.getProperty(STATE_CALENDAR_ID);
  if (!settings.calendarId || settings.calendarId !== savedCal) {
    throw new Error('設定シートのカレンダーIDが、初期設定のときの値と違います。初期設定をやり直してください。');
  }
  return { skip: false, calendarId: settings.calendarId };
}

function summarizeResult_(r) {
  const head = r.breakerTripped ? '中止(安全装置)' : r.interrupted ? '中断' : '完了';
  return Utilities.formatDate(new Date(), TZ, 'M/d H:mm') + ' ' + head
    + ' 新規' + r.created + ' 更新' + r.updated + ' 削除' + r.removed
    + (r.warnings && r.warnings.length ? ' 警告' + r.warnings.length : '');
}

// ================================================================
//  同期の核(カレンダーと対応表だけを扱う。テストではここを直接呼ぶ)
// ================================================================

/**
 * desired: { キー: 予定の中身(Domain.js の makeEvent_ の形) }
 * opts: { force, maxCreates, maxDeletes }
 */
function syncCore_(desired, calendarId, props, opts) {
  const beganAt = Date.now();
  const maxCreates = opts.maxCreates || MAX_CREATES_PER_RUN;
  const maxDeletes = opts.maxDeletes || MAX_DELETES_PER_RUN;

  let map = loadMap_(props.getProperties());
  const r = { created: 0, updated: 0, adopted: 0, removed: 0, unchanged: 0, rebuilt: false, interrupted: false, breakerTripped: false };

  // 対応表が空、または全件を再同期: 専用カレンダーを全件読んで対応表を作り直す(計画 4-1)
  if (Object.keys(map).length === 0 || opts.force) {
    const rebuilt = rebuildMapFromCalendar_(calendarId, props, maxDeletes);
    if (rebuilt.interrupted) { r.interrupted = true; return finish_(props, r, map); }
    map = rebuilt.map;
    r.removed += rebuilt.removedDuplicates;
    r.rebuilt = true;
  }

  // --- 追加・更新(変更がないものはカレンダーにアクセスしない) ---
  const keys = Object.keys(desired);
  for (let i = 0; i < keys.length; i++) {
    if (Date.now() - beganAt > TIME_BUDGET_MS) { r.interrupted = true; break; }
    const key = keys[i];
    const d = desired[key];
    const hash = hashOf_(eventHashSource_(d));
    const entry = map[key];
    if (entry && entry.hash === hash && !opts.force) { r.unchanged++; continue; }

    let eventId = entry ? entry.eventId : null;
    if (!eventId) {
      const found = findEventsByKey_(calendarId, key);
      if (found.length > 0) { eventId = found[0].id; r.adopted++; }
    }

    const resource = toEventResource_(d, key);
    let saved = null;
    if (eventId) {
      try {
        saved = Calendar.Events.update(resource, calendarId, eventId);
        if (entry) r.updated++;
      } catch (e) {
        if (isRateLimitError_(e)) { Logger.log('レート制限のため中断します: ' + e); r.interrupted = true; break; }
        eventId = null; // 手で消された等。作る前にもう一度確かめる
      }
    }
    if (!saved) {
      const again = findEventsByKey_(calendarId, key);
      if (again.length > 0) {
        try {
          saved = Calendar.Events.update(resource, calendarId, again[0].id);
          r.adopted++;
        } catch (e) {
          if (isRateLimitError_(e)) { r.interrupted = true; break; }
        }
      }
    }
    if (!saved) {
      if (r.created >= maxCreates) {
        r.breakerTripped = true;
        Logger.log('安全装置: 1回の新規作成が上限 ' + maxCreates + ' 件に達したため、以降の作成を中止します');
        break;
      }
      try {
        saved = Calendar.Events.insert(resource, calendarId);
        r.created++;
      } catch (e) {
        if (isRateLimitError_(e)) { Logger.log('レート制限のため中断します: ' + e); r.interrupted = true; break; }
        throw e;
      }
    }
    map[key] = { eventId: saved.id, hash: hash };
    saveOne_(props, key, saved.id, hash); // 1件ごとに保存する(強制終了されても成果が残る)
  }

  // --- シートから消えた・対象外になったものを削除 ---
  if (!r.interrupted && !r.breakerTripped) {
    const mapKeys = Object.keys(map);
    for (let i = 0; i < mapKeys.length; i++) {
      if (Date.now() - beganAt > TIME_BUDGET_MS) { r.interrupted = true; break; }
      const key = mapKeys[i];
      if (desired[key]) continue;
      if (r.removed >= maxDeletes) {
        r.breakerTripped = true;
        Logger.log('安全装置: 1回の削除が上限 ' + maxDeletes + ' 件に達したため、以降の削除を中止します');
        break;
      }
      try {
        Calendar.Events.remove(calendarId, map[key].eventId);
        r.removed++;
      } catch (e) {
        if (isRateLimitError_(e)) { Logger.log('レート制限のため中断します: ' + e); r.interrupted = true; break; }
        // すでに存在しない場合は、対応表から外すだけ
      }
      delete map[key];
      deleteOne_(props, key);
    }
  }

  return finish_(props, r, map);
}

function finish_(props, r, map) {
  updateBreakerState_(props, r.breakerTripped);
  r.managed = Object.keys(map).length;
  Logger.log('同期' + (r.breakerTripped ? '中止(安全装置)' : r.interrupted ? '中断' : '完了')
    + ': 変更なし ' + r.unchanged + ' / 新規 ' + r.created + ' / 更新 ' + r.updated
    + ' / 引き継ぎ ' + r.adopted + ' / 削除 ' + r.removed + '(管理対象 ' + r.managed + ' 件)'
    + (r.rebuilt ? ' ※対応表をカレンダーから作り直しました' : '')
    + (r.interrupted ? '\n※途中で中断しました。もう一度実行すると続きから再開します' : ''));
  return r;
}

/**
 * 専用カレンダーの trackerKey 付きの予定を全件読み、対応表を作り直す。
 * 同じキーの予定が2件以上あれば、1件を残して削除する。
 * ハッシュは空にする(次の処理で必ず内容を書き直し、手で動かされた予定も戻すため)。
 */
function rebuildMapFromCalendar_(calendarId, props, maxDeletes) {
  // 古い対応表を消す
  const all = props.getProperties();
  Object.keys(all).forEach(function (k) { if (isMapKey_(k)) props.deleteProperty(k); });

  const map = {};
  let removedDuplicates = 0;
  let pageToken = null;
  do {
    let res;
    try {
      res = Calendar.Events.list(calendarId, { maxResults: 250, showDeleted: false, singleEvents: false, pageToken: pageToken || undefined });
    } catch (e) {
      if (isRateLimitError_(e)) return { interrupted: true, map: map, removedDuplicates: removedDuplicates };
      throw e;
    }
    (res.items || []).forEach(function (ev) {
      const shared = ev.extendedProperties && ev.extendedProperties.shared;
      const key = shared && shared[TAG_KEY];
      if (!key) return;
      if (map[key]) {
        if (removedDuplicates < maxDeletes) {
          try { Calendar.Events.remove(calendarId, ev.id); removedDuplicates++; } catch (e) { /* 次回に回す */ }
        }
        return;
      }
      map[key] = { eventId: ev.id, hash: '' };
      saveOne_(props, key, ev.id, '');
    });
    pageToken = res.nextPageToken;
  } while (pageToken);
  return { interrupted: false, map: map, removedDuplicates: removedDuplicates };
}

/**
 * 実行前に、作成と削除がそれぞれ何件になりそうかを数える(手動の同期で確認を出すため)。
 * 対応表にないキーは作成の候補、対応表にあって desired にないキーは削除の候補として数える。
 */
function planCounts_(desired, props) {
  const map = loadMap_(props.getProperties());
  let creates = 0, deletes = 0;
  Object.keys(desired).forEach(function (k) { if (!map[k]) creates++; });
  Object.keys(map).forEach(function (k) { if (!desired[k]) deletes++; });
  return { creates: creates, deletes: deletes, mapEmpty: Object.keys(map).length === 0 };
}

// ================================================================
//  カレンダー
// ================================================================

/** trackerKey で予定を探す。日付の範囲を指定しないので、何年先の予定でも見つかる */
function findEventsByKey_(calendarId, key) {
  const res = Calendar.Events.list(calendarId, {
    sharedExtendedProperty: TAG_KEY + '=' + key,
    maxResults: 50,
    showDeleted: false,
    singleEvents: false,
  });
  return res.items || [];
}

function toEventResource_(d, key) {
  const shared = {};
  shared[TAG_KEY] = key;
  const resource = {
    summary: d.title,
    colorId: d.colorId,
    start: d.start,
    end: d.end,
    description: d.description,
    reminders: d.reminders,
    extendedProperties: { shared: shared },
  };
  if (d.location) resource.location = d.location;
  return resource;
}

function isRateLimitError_(e) {
  const msg = String(e && e.message ? e.message : e);
  return msg.indexOf('Rate Limit') !== -1
    || msg.indexOf('rateLimitExceeded') !== -1
    || msg.indexOf('quota') !== -1
    || msg.indexOf('too many') !== -1;
}

function hashOf_(str) {
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, str, Utilities.Charset.UTF_8);
  let hex = '';
  for (let i = 0; i < 8; i++) {
    hex += ('0' + (bytes[i] & 0xFF).toString(16)).slice(-2);
  }
  return hex;
}

// ================================================================
//  対応表(1キー = 1プロパティ。1件ごとに保存できる)
// ================================================================

function isMapKey_(key) {
  return key.lastIndexOf(MAP_PREFIX, 0) === 0;
}

function loadMap_(all) {
  const map = {};
  Object.keys(all).forEach(function (key) {
    if (!isMapKey_(key)) return;
    const value = String(all[key]);
    const sep = value.indexOf('|');
    if (sep === -1) return;
    map[key.substring(MAP_PREFIX.length)] = { eventId: value.substring(0, sep), hash: value.substring(sep + 1) };
  });
  return map;
}

function saveOne_(props, key, eventId, hash) {
  props.setProperty(MAP_PREFIX + key, eventId + '|' + hash);
}

function deleteOne_(props, key) {
  props.deleteProperty(MAP_PREFIX + key);
}

// ================================================================
//  安全装置とトリガー
// ================================================================

/** 安全装置の作動履歴を更新する。連続で作動したら暴走とみなし、定期同期を止める */
function updateBreakerState_(props, tripped) {
  if (!tripped) {
    props.deleteProperty(BREAKER_TRIPS_KEY);
    return;
  }
  const trips = Number(props.getProperty(BREAKER_TRIPS_KEY) || 0) + 1;
  props.setProperty(BREAKER_TRIPS_KEY, String(trips));
  Logger.log('安全装置の連続作動: ' + trips + ' / ' + MAX_BREAKER_TRIPS + ' 回');
  if (trips >= MAX_BREAKER_TRIPS) {
    stopTrigger();
    Logger.log('異常と判断して定期同期を止めました。原因を確かめ、メニューの「同期を再開」で再開してください。');
  }
}

function resetBreaker() {
  PropertiesService.getScriptProperties().deleteProperty(BREAKER_TRIPS_KEY);
}

/** 定期同期と編集時のトリガーを作り直す(何度実行しても1つずつになる) */
function setupTrigger() {
  if (ALLOWED_TRIGGER_INTERVALS.indexOf(TRIGGER_INTERVAL_MINUTES) === -1) {
    throw new Error('TRIGGER_INTERVAL_MINUTES は ' + ALLOWED_TRIGGER_INTERVALS.join(' / ') + ' のどれかにしてください');
  }
  deleteOwnTriggers_([SYNC_HANDLER, EDIT_HANDLER]);
  ScriptApp.newTrigger(SYNC_HANDLER).timeBased().everyMinutes(TRIGGER_INTERVAL_MINUTES).create();
  ScriptApp.newTrigger(EDIT_HANDLER).forSpreadsheet(ss_()).onEdit().create();
}

/** 定期同期のトリガーを止める(編集時のトリガーは残す) */
function stopTrigger() {
  deleteOwnTriggers_([SYNC_HANDLER]);
}

function deleteOwnTriggers_(handlers) {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (handlers.indexOf(t.getHandlerFunction()) !== -1) ScriptApp.deleteTrigger(t);
  });
}

function listTriggers() {
  return ScriptApp.getProjectTriggers().map(function (t) { return t.getHandlerFunction(); });
}
