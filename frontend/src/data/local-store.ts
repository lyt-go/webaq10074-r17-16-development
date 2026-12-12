import { readStoreValue, writeStoreValue, writeStoreValueAsync } from '../../workbench-storage.js'
import { SEED_ROWS } from './seed'
import type { EntryRow } from './types'

// 本地持久化：数据放在 localStorage 里，刷新、关掉再打开都还在。
const STORAGE_KEY = 'release-verify-desk:entries'

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function readStorage(): Record<string, EntryRow[]> {
  const fallback = clone(SEED_ROWS)
  if (typeof window === 'undefined' || !window.localStorage) {
    return fallback
  }
  const stored = readStoreValue(STORAGE_KEY) as Record<string, EntryRow[]> | undefined
  if (!stored) {
    writeStoreValue(STORAGE_KEY, clone(fallback))
    return fallback
  }
  try {
    return { ...fallback, ...stored }
  } catch {
    writeStoreValue(STORAGE_KEY, clone(fallback))
    return fallback
  }
}

let cache: Record<string, EntryRow[]> | null = null

export function allRows(): Record<string, EntryRow[]> {
  if (cache === null) {
    cache = readStorage()
  }
  return cache
}

export function listRows(key: string): EntryRow[] {
  return allRows()[key] ?? []
}

export function saveRows(key: string, rows: EntryRow[]): void {
  const next = { ...allRows(), [key]: rows }
  cache = next
  if (typeof window !== 'undefined' && window.localStorage) {
    writeStoreValue(STORAGE_KEY, next)
  }
}

// 全库接班导入等大批量场景使用：分片之间让出主线程，避免长任务。
export async function saveAllRowsAsync(rows: Record<string, EntryRow[]>): Promise<void> {
  cache = rows
  if (typeof window !== 'undefined' && window.localStorage) {
    await writeStoreValueAsync(STORAGE_KEY, rows)
  }
}

export function resetRows(key: string): EntryRow[] {
  const rows = clone(SEED_ROWS[key] ?? [])
  saveRows(key, rows)
  return rows
}

export function storageKey(): string {
  return STORAGE_KEY
}
