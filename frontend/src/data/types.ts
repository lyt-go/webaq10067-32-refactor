/** 工作台的记录、分页结果与操作回执。 */

export type EntryRow = {
  id: number
  status: string
  pending: boolean
  abnormal: boolean
  [field: string]: string | number | boolean
}

export type ModuleMeta = {
  key: string
  name: string
  entity: string
  desc: string
  fields: string[]
  statuses: string[]
  actions: string[]
  actionTargets: Record<string, string>
  hold?: { action: string; source: string; match_field: string; source_status: string; message: string } | null
  metrics: string[]
}

export type PageResult = {
  items: EntryRow[]
  total: number
  page: number
  size: number
}

export type ActionResult = {
  ok: boolean
  message: string
  /** 确认剖面等跨模块动作落盘失败时，携带可在性能基线模块复测的挂起凭据键。 */
  pendingConfirmationKey?: string
}

/**
 * 确认剖面的挂起复测凭据。
 * 剖面状态已落盘但性能基线联动写入失败（如配额不足、另一笔大体量观测占用存储）时，
 * 把当时确认所用的原观察快照独立留存，复测者可凭此从性能基线模块重跑。
 */
export type PendingConfirmation = {
  confirmationKey: string
  profileId: number
  /** 确认那一刻的剖面快照，复测只能基于这份原观察，不得被后续大样本或新确认改写。 */
  profileSnapshot: EntryRow
  baseline: {
    version: string
    owner: string
    profileName: string
    indicator: string
  }
  status: '待复测' | '补写成功' | '已退回'
  queuedAt: string
  lastReplayAt: string | null
  lastError: string | null
  attempts: number
}

export type ConfirmationReplayResult = {
  ok: boolean
  status: PendingConfirmation['status']
  message: string
  /** 原复查保留的那笔剖面观察是否仍完好、未被覆盖。 */
  keptIntact: boolean
  /** 原性能基线是否已（补）落地。 */
  baselineLanded: boolean
}

export type OverviewResult = {
  cards: { label: string; value: number }[]
  modules: { name: string; created: number; pending: number; abnormal: number }[]
}
