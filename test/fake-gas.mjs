// 同期のテスト用の、GAS の API の偽物(カレンダー・プロパティ・トリガーなど)。
import crypto from 'node:crypto';

export function makeFakeGas({ events = [], props = {}, triggers = [] } = {}) {
  const store = { ...props };
  const calendar = events.map((e) => structuredClone(e));
  const calls = { list: 0, insert: 0, update: 0, remove: 0 };
  const logs = [];
  const trig = triggers.map((h) => ({ handler: h }));
  let seq = 1;
  let failInsertAfter = Infinity;

  const byKey = (ev) => ev.extendedProperties?.shared?.trackerKey;

  const globals = {
    Logger: { log: (m) => logs.push(String(m)) },
    Utilities: {
      DigestAlgorithm: { MD5: 'MD5' },
      Charset: { UTF_8: 'UTF_8' },
      computeDigest(_a, str) {
        const buf = crypto.createHash('md5').update(str, 'utf8').digest();
        return Array.from(buf).map((b) => (b > 127 ? b - 256 : b));
      },
      formatDate: (d) => d.toISOString(),
      getUuid: () => crypto.randomUUID(),
    },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (k in store ? store[k] : null),
        setProperty: (k, v) => { store[k] = String(v); },
        deleteProperty: (k) => { delete store[k]; },
        getProperties: () => ({ ...store }),
      }),
    },
    ScriptApp: {
      getProjectTriggers: () => trig.map((t) => ({ getHandlerFunction: () => t.handler, __t: t })),
      deleteTrigger: (t) => { const i = trig.indexOf(t.__t); if (i >= 0) trig.splice(i, 1); },
    },
    Calendar: {
      Events: {
        list(_cal, params = {}) {
          calls.list++;
          let items = calendar;
          if (params.sharedExtendedProperty) {
            const [k, v] = params.sharedExtendedProperty.split('=');
            items = items.filter((e) => e.extendedProperties?.shared?.[k] === v);
          }
          const size = params.maxResults || 250;
          const start = params.pageToken ? Number(params.pageToken) : 0;
          const page = items.slice(start, start + size);
          const next = start + size < items.length ? String(start + size) : undefined;
          return { items: structuredClone(page), nextPageToken: next };
        },
        insert(resource) {
          calls.insert++;
          if (calls.insert > failInsertAfter) throw new Error('insert failed');
          const ev = { ...structuredClone(resource), id: 'ev' + seq++ };
          calendar.push(ev);
          return structuredClone(ev);
        },
        update(resource, _cal, id) {
          calls.update++;
          const i = calendar.findIndex((e) => e.id === id);
          if (i < 0) throw new Error('Not Found');
          calendar[i] = { ...structuredClone(resource), id };
          return structuredClone(calendar[i]);
        },
        remove(_cal, id) {
          calls.remove++;
          const i = calendar.findIndex((e) => e.id === id);
          if (i < 0) throw new Error('Not Found');
          calendar.splice(i, 1);
        },
      },
    },
  };

  return {
    globals,
    store,
    calendar,
    calls,
    logs,
    triggers: trig,
    keysInCalendar: () => calendar.map(byKey).sort(),
    resetCalls: () => { for (const k of Object.keys(calls)) calls[k] = 0; },
    failInsertAfter: (n) => { failInsertAfter = n; },
  };
}
