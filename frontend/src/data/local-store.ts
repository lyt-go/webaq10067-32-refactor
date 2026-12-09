import { SEED_ROWS } from './seed'
import type { EntryRow } from './types'

// 本地持久化：数据放在 localStorage 里，刷新、关掉再打开都还在。
const STORAGE_KEY = 'perf-profile-desk:entries'

// 最近一次落盘失败信息。配额不足或其他写入异常会被捕获留痕，
// 供上层（确认剖面的复测清单）判断是否需要退回重试，而不是静默丢数据。
let lastWriteError: string | null = null

// 外部写入（其他标签页、另一笔大体量观测的写入）导致缓存与存储不一致时置位。
let stale = false

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function hasStorage(): boolean {
  return typeof window !== 'undefined' && !!window.localStorage
}

function readStorage(): Record<string, EntryRow[]> {
  const fallback = clone(SEED_ROWS)
  if (!hasStorage()) {
    return fallback
  }
  const raw = window.localStorage.getItem(STORAGE_KEY)
  if (!raw) {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(fallback))
      lastWriteError = null
    } catch (error) {
      lastWriteError = error instanceof Error ? error.message : String(error)
    }
    return fallback
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, EntryRow[]>
    return { ...fallback, ...parsed }
  } catch {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(fallback))
    } catch (error) {
      lastWriteError = error instanceof Error ? error.message : String(error)
    }
    return fallback
  }
}

let cache: Record<string, EntryRow[]> | null = null

// 其他标签页写入整份数据时，本页缓存可能已过期。确认剖面的复测流程
// 依赖该标记判断要不要先与存储里的最新状态对齐，避免覆盖别人的真实测量。
if (hasStorage()) {
  window.addEventListener('storage', (event: StorageEvent) => {
    if (event.key === STORAGE_KEY && event.newValue !== null) {
      stale = true
    }
  })
}

export function allRows(): Record<string, EntryRow[]> {
  if (cache === null || stale) {
    cache = readStorage()
    stale = false
  }
  return cache
}

export function listRows(key: string): EntryRow[] {
  return allRows()[key] ?? []
}

/** 读取最近一次落盘失败信息，读取后清除。 */
export function consumeWriteError(): string | null {
  const error = lastWriteError
  lastWriteError = null
  return error
}

export function isStale(): boolean {
  return stale
}

export function saveRows(key: string, rows: EntryRow[]): void {
  if (!hasStorage()) {
    cache = { ...allRows(), [key]: rows }
    return
  }
  const next = { ...allRows(), [key]: rows }
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  } catch (error) {
    // 配额不足等失败不再向上抛出后被吞掉：留痕给确认流程做退回/复测处理。
    // 内存缓存维持旧值，避免出现「缓存里有、存储里没有」的幽灵数据误导复测判断。
    lastWriteError = error instanceof Error ? error.message : String(error)
    throw error
  }
  lastWriteError = null
  cache = next
}

/**
 * 只把单个模块的数据合并写回存储，读取的是存储里的最新整份快照，
 * 而不是本页可能已过期的缓存。用于确认剖面失败后的原基线补写：
 * 另一笔体量大的观测可能已经把更新的数据写进存储，这里只补自己那一笔，
 * 不把对方（或当前大样本、旧/新确认）的同路径数据覆盖掉。
 */
export function persistModuleMerge(key: string, rows: EntryRow[]): void {
  if (!hasStorage()) {
    cache = { ...allRows(), [key]: rows }
    return
  }
  let stored: Record<string, EntryRow[]> = {}
  const raw = window.localStorage.getItem(STORAGE_KEY)
  if (raw) {
    try {
      stored = JSON.parse(raw) as Record<string, EntryRow[]>
    } catch {
      stored = {}
    }
  }
  const merged = { ...stored, [key]: rows }
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(merged))
    lastWriteError = null
  } catch (error) {
    lastWriteError = error instanceof Error ? error.message : String(error)
    throw error
  }
  // 落盘成功后再刷新内存缓存，保持后续读取与存储一致。
  cache = merged
  stale = false
}

export function resetRows(key: string): EntryRow[] {
  const rows = clone(SEED_ROWS[key] ?? [])
  saveRows(key, rows)
  return rows
}

export function storageKey(): string {
  return STORAGE_KEY
}

/** 仅供自动化验证使用：换一个模拟存储实例后，重置模块级缓存与失败留痕。 */
export function __resetCachesForVerify(): void {
  cache = null
  stale = false
  lastWriteError = null
}
