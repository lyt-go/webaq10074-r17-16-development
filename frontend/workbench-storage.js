// 工作台本地存储的统一读写层。
// 小台账仍落在原 key 上，保持与既有页面和旧备份文件字节兼容；
// 大台账（例如上万条资源记录）自动拆成多个分片，避免单次序列化和
// localStorage 写入形成超过预算的主线程长任务。
// 读取方永远先看分片，再回退到旧的单 key；旧数据在首次写入时才迁移。

const SHARD_ITEMS = 400;
const SHARD_BYTES = 120 * 1024;
const shardKey = (key, index) => `${key}::shard-${index}`;

function isObjectStore(value) {
  return value && typeof value === 'object' && !Array.isArray(value);
}

function chunkArray(items) {
  const chunks = [];
  for (let i = 0; i < items.length; i += SHARD_ITEMS) {
    chunks.push(items.slice(i, i + SHARD_ITEMS));
  }
  return chunks;
}

// 对象台账按顶层条目拆片；单条数组长的模块（如 entries.source）
// 可以跨多个分片，读取时同键数组按顺序拼接。
function chunkObject(value) {
  const chunks = [];
  let current = {};
  let currentBytes = 0;
  const flush = () => {
    if (currentBytes > 0) {
      chunks.push(current);
      current = {};
      currentBytes = 0;
    }
  };
  for (const [key, item] of Object.entries(value)) {
    if (Array.isArray(item)) {
      flush();
      for (let i = 0; i < item.length; i += SHARD_ITEMS) {
        chunks.push({ [key]: item.slice(i, i + SHARD_ITEMS) });
      }
    } else {
      const bytes = key.length + JSON.stringify(item).length + 8;
      if (currentBytes > 0 && currentBytes + bytes > SHARD_BYTES) flush();
      current[key] = item;
      currentBytes += bytes;
    }
  }
  flush();
  return chunks;
}

// 统一拆片入口：返回的每一片都可单独 JSON 序列化。
export function chunkValue(value) {
  if (Array.isArray(value)) return chunkArray(value);
  if (isObjectStore(value)) return chunkObject(value);
  return [value];
}

function needsSharding(value) {
  if (Array.isArray(value)) return value.length > SHARD_ITEMS;
  if (isObjectStore(value)) {
    if (Object.keys(value).length > SHARD_ITEMS) return true;
    return Object.values(value).some(item => Array.isArray(item) && item.length > SHARD_ITEMS);
  }
  return false;
}

function mergeObjectPiece(merged, piece, isFirstPiece) {
  for (const [key, value] of Object.entries(piece)) {
    // 大数组会被拆到多个分片的同名键下，按顺序拼接而不是互相覆盖。
    if (Array.isArray(value) && Array.isArray(merged[key]) && !isFirstPiece) {
      merged[key].push(...value);
    } else {
      merged[key] = value;
    }
  }
}

function assemble(pieces) {
  let merged;
  let index = 0;
  for (const piece of pieces) {
    const isFirstPiece = index === 0;
    index += 1;
    if (piece === null || piece === undefined) continue;
    if (merged === undefined) {
      merged = Array.isArray(piece) ? [] : isObjectStore(piece) ? {} : piece;
      if (isObjectStore(piece)) mergeObjectPiece(merged, piece, true);
      continue;
    }
    if (Array.isArray(merged) && Array.isArray(piece)) {
      merged.push(...piece);
    } else if (isObjectStore(merged) && isObjectStore(piece)) {
      mergeObjectPiece(merged, piece, isFirstPiece);
    }
  }
  return merged;
}

function shardIndices(key) {
  const indices = [];
  for (let i = 0; i < localStorage.length; i += 1) {
    const name = localStorage.key(i);
    if (name?.startsWith(`${key}::shard-`)) {
      indices.push(Number(name.slice(key.length + '::shard-'.length)));
    }
  }
  return indices.sort((a, b) => a - b);
}

// 同步读取某个台账（数组或键值对象）。分片优先，兼容旧的单 key。
export function readStoreValue(key) {
  const indices = shardIndices(key);
  if (!indices.length) {
    const raw = localStorage.getItem(key);
    if (raw === null) return undefined;
    try {
      return JSON.parse(raw);
    } catch {
      return undefined;
    }
  }
  return assemble(indices.map(index => {
    try {
      return JSON.parse(localStorage.getItem(shardKey(key, index)) ?? 'null');
    } catch {
      return null;
    }
  }));
}

const yieldToBrowser = () => new Promise(resolve => setTimeout(resolve, 0));

// 异步读取：逐片解析并在片间让出主线程，供全库备份/恢复使用。
export async function readStoreValueAsync(key) {
  const indices = shardIndices(key);
  if (!indices.length) {
    const raw = localStorage.getItem(key);
    if (raw === null) return undefined;
    try {
      return JSON.parse(raw);
    } catch {
      return undefined;
    }
  }
  const pieces = [];
  for (const index of indices) {
    try {
      pieces.push(JSON.parse(localStorage.getItem(shardKey(key, index)) ?? 'null'));
    } catch {
      pieces.push(null);
    }
    // eslint-disable-next-line no-await-in-loop
    await yieldToBrowser();
  }
  return assemble(pieces);
}

function removeShards(key) {
  for (const index of shardIndices(key)) localStorage.removeItem(shardKey(key, index));
}

function currentShardKeys(key) {
  return new Set(shardIndices(key).map(index => shardKey(key, index)));
}

// 同步写入。小于分片阈值的台账保持单 key；大台账拆分写入，
// 每次只序列化一个分片。
export function writeStoreValue(key, value) {
  if (value === undefined || value === null) {
    removeShards(key);
    localStorage.removeItem(key);
    return;
  }
  if (!needsSharding(value)) {
    removeShards(key);
    localStorage.setItem(key, JSON.stringify(value));
    return;
  }
  localStorage.removeItem(key);
  const oldKeys = currentShardKeys(key);
  chunkValue(value).forEach((chunk, index) => {
    localStorage.setItem(shardKey(key, index), JSON.stringify(chunk));
    oldKeys.delete(shardKey(key, index));
  });
  for (const name of oldKeys) localStorage.removeItem(name);
}

// 异步写入：在每个分片之间让出主线程，保证导入大台账时
// 最长主线程任务仍受限。
export async function writeStoreValueAsync(key, value) {
  if (value === undefined || value === null) {
    writeStoreValue(key, value);
    return;
  }
  if (!needsSharding(value)) {
    writeStoreValue(key, value);
    return;
  }
  localStorage.removeItem(key);
  const oldKeys = currentShardKeys(key);
  for (const [index, chunk] of chunkValue(value).entries()) {
    localStorage.setItem(shardKey(key, index), JSON.stringify(chunk));
    oldKeys.delete(shardKey(key, index));
    // 每片之后让出一次，避免连续写入合并成长任务。
    // eslint-disable-next-line no-await-in-loop
    await yieldToBrowser();
  }
  for (const name of oldKeys) localStorage.removeItem(name);
}

// 全库备份/恢复用：枚举全部工作台逻辑台账 key（去掉分片后缀）。
export function logicalWorkbenchKeys(prefix) {
  const keys = new Set();
  for (let i = 0; i < localStorage.length; i += 1) {
    const name = localStorage.key(i);
    if (!name?.startsWith(prefix)) continue;
    const marker = name.indexOf('::shard-');
    keys.add(marker > 0 ? name.slice(0, marker) : name);
  }
  return [...keys];
}

export { SHARD_ITEMS, SHARD_BYTES, yieldToBrowser };
