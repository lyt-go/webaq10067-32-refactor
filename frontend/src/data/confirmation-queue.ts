import type { PendingConfirmation } from './types'

// 确认复测清单使用独立存储键：它只存轻量凭据，与加载时序等大体量业务数据隔离。
// 业务主存储配额不足时，这份失败凭据仍有机会单独写进去，复测者才能从性能基线模块重跑。
const QUEUE_KEY = 'perf-profile-desk:pending-confirmations'

// 即便极端情况下独立键也写不进，至少在当前页面会话内留底，刷新前仍可处理。
const memoryFallback: PendingConfirmation[] = []

function hasStorage(): boolean {
  return typeof window !== 'undefined' && !!window.localStorage
}

function readQueue(): PendingConfirmation[] {
  if (!hasStorage()) return [...memoryFallback]
  const raw = window.localStorage.getItem(QUEUE_KEY)
  if (!raw) return [...memoryFallback]
  try {
    const parsed = JSON.parse(raw) as PendingConfirmation[]
    return Array.isArray(parsed) ? parsed : [...memoryFallback]
  } catch {
    return [...memoryFallback]
  }
}

function writeQueue(queue: PendingConfirmation[]): boolean {
  if (!hasStorage()) {
    memoryFallback.splice(0, memoryFallback.length, ...queue)
    return true
  }
  try {
    window.localStorage.setItem(QUEUE_KEY, JSON.stringify(queue))
    return true
  } catch {
    // 独立键也写不进时退回内存留底，本会话内仍可见、可复测。
    memoryFallback.splice(0, memoryFallback.length, ...queue)
    return false
  }
}

export function listPendingConfirmations(): PendingConfirmation[] {
  return readQueue().sort((a, b) => (a.queuedAt < b.queuedAt ? -1 : 1))
}

export function getPendingConfirmation(confirmationKey: string): PendingConfirmation | undefined {
  return readQueue().find((item) => item.confirmationKey === confirmationKey)
}

/** 追加一条挂起凭据；返回 false 表示持久化失败、仅内存留底。 */
export function enqueuePendingConfirmation(pending: PendingConfirmation): boolean {
  const queue = readQueue()
  if (queue.some((item) => item.confirmationKey === pending.confirmationKey)) {
    return writeQueue(queue)
  }
  queue.push(pending)
  return writeQueue(queue)
}

export function updatePendingConfirmation(
  confirmationKey: string,
  patch: Partial<PendingConfirmation>,
): boolean {
  const queue = readQueue()
  const index = queue.findIndex((item) => item.confirmationKey === confirmationKey)
  if (index < 0) return false
  queue[index] = { ...queue[index], ...patch }
  return writeQueue(queue)
}

export function removePendingConfirmation(confirmationKey: string): boolean {
  const queue = readQueue().filter((item) => item.confirmationKey !== confirmationKey)
  return writeQueue(queue)
}

/** 仅供自动化验证使用：清理内存兜底队列。 */
export function __resetQueueForVerify(): void {
  memoryFallback.splice(0, memoryFallback.length)
}
