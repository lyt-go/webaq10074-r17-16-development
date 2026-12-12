// 全库接班备份：把工作台全部 localStorage 台账（含分片）导出为逐行 JSON，
// 导入时按台账合并、保留本机原有办理事实，并把检查单等业务引用重新指向
// 本机记录。所有重活都按分片切分并在片间让出主线程，避免长任务。

import {
  chunkValue,
  logicalWorkbenchKeys,
  readStoreValue,
  readStoreValueAsync,
  writeStoreValueAsync,
  yieldToBrowser,
} from './workbench-storage.js';

const PREFIX = 'release-verify-desk:';
const ENTRIES_KEY = `${PREFIX}entries`;
const ORDERS_KEY = `${PREFIX}smoke-orders`;
export const BACKUP_TYPE = 'release-verify-desk-full-backup';
const LEGACY_ENTRIES_HINT = new Set([
  'release', 'source', 'integrity', 'cdn', 'public_path', 'fallback', 'preload',
  'header', 'compression', 'redirects', 'robot', 'sitemap', 'monitoring',
  'rollback2', 'canary', 'version', 'test2', 'handover2',
]);

function stableOrigin(backupId, module, id) {
  return `${backupId}:${module}:${id}`;
}

// 工作台条目台账的合并：本机记录原样保留；同一份接班材料重复选入时按
// 来源标记去重；数字编号冲突的外来记录另编号，并回传旧编号→新编号映射。
// 大批量模块分批处理并在批间让出主线程。
async function mergeEntryModules(importedModules, backupId) {
  const current = readStoreValue(ENTRIES_KEY) ?? {};
  const merged = {};
  const idMaps = {};
  const BATCH = 300;
  for (const [module, importedRows] of Object.entries(importedModules)) {
    if (!Array.isArray(importedRows)) continue;
    const localRows = Array.isArray(current[module]) ? [...current[module]] : [];
    // 用索引做来源去重和编号冲突判断，避免逐行线性扫描形成长任务。
    const originIndex = new Map(localRows.map(row => [row.__origin, row]).filter(([origin]) => Boolean(origin)));
    const usedIds = new Set(localRows.map(row => Number(row.id)));
    let nextId = localRows.reduce((max, row) => Math.max(max, Number(row.id) || 0), 0);
    const map = new Map();
    for (let start = 0; start < importedRows.length; start += BATCH) {
      for (const raw of importedRows.slice(start, start + BATCH)) {
        if (!raw || typeof raw !== 'object' || !('id' in raw)) continue;
        const originalId = Number(raw.id);
        const origin = typeof raw.__origin === 'string' && raw.__origin
          ? raw.__origin
          : stableOrigin(backupId, module, originalId);
        const already = originIndex.get(origin);
        if (already) {
          map.set(originalId, Number(already.id));
          continue;
        }
        let newId = originalId;
        if (usedIds.has(originalId)) {
          nextId += 1;
          while (usedIds.has(nextId)) nextId += 1;
          newId = nextId;
        } else {
          nextId = Math.max(nextId, originalId);
        }
        const row = { ...raw, id: newId, __origin: origin };
        localRows.push(row);
        originIndex.set(origin, row);
        usedIds.add(newId);
        map.set(originalId, newId);
      }
      // 每批之后让出主线程。
      // eslint-disable-next-line no-await-in-loop
      await yieldToBrowser();
    }
    merged[module] = localRows;
    idMaps[module] = map;
  }
  // 备份里没有、本机已有的模块保持不变。
  for (const [module, rows] of Object.entries(current)) {
    if (!merged[module]) merged[module] = rows;
  }
  return { merged, idMaps };
}

// 检查单里的测试项目数字编号要改指向本机合并后的项目，
// 同时保留原编号，检查席按原单送回的回执仍能对上。
function remapSmokeOrders(orders, idMaps) {
  const testMap = idMaps?.test2;
  if (!(testMap instanceof Map) || typeof orders !== 'object' || orders === null) return orders;
  const remapped = {};
  for (const [uuid, order] of Object.entries(orders)) {
    const originalProjectId = Number(order?.project?.id);
    if (!Number.isFinite(originalProjectId)) {
      remapped[uuid] = order;
      continue;
    }
    const localProjectId = testMap.get(originalProjectId) ?? originalProjectId;
    remapped[uuid] = {
      ...order,
      project: { ...order.project, id: localProjectId, originalId: originalProjectId },
    };
  }
  return remapped;
}

// 键值台账合并：双方按键并集保留，同键以本机为准（本机实际检查、验收与
// 放行时间不被接班材料覆盖；本机暂缺的业务事实从材料补齐）。
function mergeObjectStore(localValue, importedValue) {
  if (!importedValue || typeof importedValue !== 'object' || Array.isArray(importedValue)) {
    return localValue ?? importedValue;
  }
  return { ...importedValue, ...(localValue ?? {}) };
}

export async function exportFullBackup({ onProgress } = {}) {
  const keys = logicalWorkbenchKeys(PREFIX);
  const backupId = crypto.randomUUID();
  const header = {
    type: BACKUP_TYPE,
    formatVersion: 1,
    backupId,
    exportedAt: new Date().toISOString(),
    keyCount: keys.length,
  };
  const parts = [`${JSON.stringify(header)}\n`];
  let exportedStores = 0;
  for (const key of keys) {
    // 逐片读取，避免把上万条记录一次性读回并序列化。
    // eslint-disable-next-line no-await-in-loop
    const value = await readStoreValueAsync(key);
    if (value === undefined) continue;
    const chunks = chunkValue(value);
    parts.push(`${JSON.stringify({
      kind: 'begin',
      key,
      valueType: Array.isArray(value) ? 'array' : typeof value === 'object' ? 'object' : 'primitive',
      chunks: chunks.length,
    })}\n`);
    for (const chunk of chunks) {
      parts.push(`${JSON.stringify({ kind: 'chunk', key, value: chunk })}\n`);
      // 每个分片后让出主线程，Blob 拼装不会退化成一次性大序列化。
      // eslint-disable-next-line no-await-in-loop
      await yieldToBrowser();
    }
    parts.push(`${JSON.stringify({ kind: 'end', key })}\n`);
    exportedStores += 1;
    onProgress?.({ phase: 'export', done: exportedStores, total: keys.length, key });
    // eslint-disable-next-line no-await-in-loop
    await yieldToBrowser();
  }
  const blob = new Blob(parts, { type: 'application/x-ndjson;charset=utf-8' });
  return { blob, backupId, keyCount: keys.length };
}

// 逐块读取文件并按行切分，避免整份 JSON 一次性解析。
async function readLines(file, onLine) {
  const reader = file.stream().getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (; ;) {
    // eslint-disable-next-line no-await-in-loop
    const { done, value } = await reader.read();
    buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done });
    let newline = buffer.indexOf('\n');
    while (newline >= 0) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      if (line.trim()) onLine(line);
      newline = buffer.indexOf('\n');
    }
    if (done) break;
    // eslint-disable-next-line no-await-in-loop
    await yieldToBrowser();
  }
  if (buffer.trim()) onLine(buffer);
}

// 旧版工作台单模块 JSON（{模块: [行]}）的兼容导入，仅用于历史小文件。
// 备份编号按文件内容派生，同一份旧材料重复选入时来源标记一致、不会产生重复行。
async function importLegacySnapshot(text, { onProgress } = {}) {
  const parsed = JSON.parse(text);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('接班文件格式异常。');
  }
  const modules = {};
  for (const [module, rows] of Object.entries(parsed)) {
    if (Array.isArray(rows) && LEGACY_ENTRIES_HINT.has(module)) modules[module] = rows;
  }
  const digestBuffer = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  const digest = Array.from(new Uint8Array(digestBuffer), byte => byte.toString(16).padStart(2, '0')).join('');
  const backupId = `legacy-${digest}`;
  const { merged } = await mergeEntryModules(modules, backupId);
  await writeStoreValueAsync(ENTRIES_KEY, merged);
  onProgress?.({ phase: 'import', done: 1, total: 1, key: ENTRIES_KEY });
  return {
    backupId,
    stores: 1,
    entryRows: Object.values(merged).reduce((sum, rows) => sum + rows.length, 0),
    legacy: true,
  };
}

export async function importFullBackup(file, { onProgress } = {}) {
  const firstLine = await new Promise((resolve, reject) => {
    const reader = file.stream().getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const pump = async () => {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done });
      const newline = buffer.indexOf('\n');
      if (newline >= 0) {
        resolve(buffer.slice(0, newline));
        return;
      }
      if (done) {
        resolve(buffer.trim());
        return;
      }
      pump().catch(reject);
    };
    pump().catch(reject);
  });

  let header;
  try {
    header = JSON.parse(firstLine);
  } catch {
    header = null;
  }
  if (!header || header.type !== BACKUP_TYPE) {
    return importLegacySnapshot(await file.text(), { onProgress });
  }
  const backupId = String(header.backupId || crypto.randomUUID());

  // 先累积条目台账，算出旧编号→本机编号映射，再合并其余台账。
  const importedEntries = {};
  const accumulators = new Map();
  let currentKey = null;
  let totalStores = 0;

  await readLines(file, line => {
    const message = JSON.parse(line);
    if (message.kind === 'begin') {
      currentKey = message.key;
      accumulators.set(message.key, { meta: message, parts: [] });
      totalStores += 1;
    } else if (message.kind === 'chunk' && currentKey && message.key === currentKey) {
      accumulators.get(message.key).parts.push(message.value);
    }
  });

  for (const [key, item] of accumulators) {
    if (key === ENTRIES_KEY) {
      for (const piece of item.parts) {
        for (const [module, rows] of Object.entries(piece)) {
          if (!Array.isArray(rows)) continue;
          importedEntries[module] = [...(importedEntries[module] ?? []), ...rows];
        }
      }
    } else if (item.meta.valueType === 'array') {
      item.value = item.parts.flat();
    } else if (item.meta.valueType === 'object') {
      item.value = Object.assign({}, ...item.parts);
    } else {
      item.value = item.parts[0];
    }
  }

  const { merged: mergedEntries, idMaps } = await mergeEntryModules(importedEntries, backupId);
  await writeStoreValueAsync(ENTRIES_KEY, mergedEntries);
  onProgress?.({ phase: 'import', done: 1, total: accumulators.size, key: ENTRIES_KEY });

  let doneStores = 1;
  for (const [key, item] of accumulators) {
    if (key === ENTRIES_KEY) continue;
    let importedValue = item.value;
    if (key === ORDERS_KEY) importedValue = remapSmokeOrders(importedValue, idMaps);
    const localValue = readStoreValue(key);
    const nextValue = item.meta.valueType === 'array'
      ? [...(Array.isArray(localValue) ? localValue : []), ...(Array.isArray(importedValue) ? importedValue : [])]
      : mergeObjectStore(localValue, importedValue);    // eslint-disable-next-line no-await-in-loop
    await writeStoreValueAsync(key, nextValue);
    doneStores += 1;
    onProgress?.({ phase: 'import', done: doneStores, total: accumulators.size, key });
    // eslint-disable-next-line no-await-in-loop
    await yieldToBrowser();
  }

  return {
    backupId,
    stores: totalStores,
    entryRows: Object.values(mergedEntries).reduce((sum, rows) => sum + rows.length, 0),
    idMaps,
    legacy: false,
  };
}
