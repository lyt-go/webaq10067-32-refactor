import {
  listRows,
  persistModuleMerge,
  saveRows,
} from '@/data/local-store'
import {
  enqueuePendingConfirmation,
  getPendingConfirmation,
  updatePendingConfirmation,
} from '@/data/confirmation-queue'
import type {
  ActionResult,
  ConfirmationReplayResult,
  EntryRow,
  PendingConfirmation,
} from '@/data/types'

const PROFILE_MODULE = 'profile'
const BASELINE_MODULE = 'baseline'
const AUTO_INDICATOR = 'profile_confirm_auto'
const CONFIRMED_STATUS = '已确认'

// 原观察完整性比对字段：这些字段一旦被当前大样本、旧确认或新确认的同路径数据改写，
// 复测就失去了原依据，必须退回而不是拿新数据补写。
const OBSERVATION_FIELDS = ['剖面名称', '采集时刻', '页面URL', '登记编号', '生效版本', '负责人']

function now(): string {
  return new Date().toISOString()
}

function describe(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  return String(error)
}

function makeConfirmationKey(profileId: number): string {
  return `CONF-${String(profileId).padStart(4, '0')}-${Date.now()}`
}

/** 配额类失败才有复测价值：存储写满后等另一笔大写入结束可能腾出空间。 */
export function isRetryableStorageError(error: unknown): boolean {
  const name = (error as { name?: string } | null)?.name
  const code = (error as { code?: number } | null)?.code
  return (
    name === 'QuotaExceededError' ||
    name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    code === 22 ||
    code === 1014
  )
}

/**
 * 按既有规则从剖面确认结果构造性能基线：
 * 同版本已有基线则不重复生成（幂等），字段、编号规则与原联动完全一致。
 * 每次基于调用时刻的最新基线列表计算 ID，避免与另一笔观测新写入的基线撞号。
 */
export function buildBaselineFromConfirmation(profile: EntryRow): EntryRow | null {
  const version = String(profile['生效版本'] || '').trim()
  if (!version) return null
  const baselines = listRows(BASELINE_MODULE)
  if (baselines.some((row) => String(row['基线版本'] || '') === version)) return null
  const newId = Math.max(0, ...baselines.map((row) => Number(row.id) || 0)) + 1
  return {
    id: newId,
    基线版本: version,
    测量指标: AUTO_INDICATOR,
    基线数值: '0',
    登记编号: `BASE-${String(newId).padStart(4, '0')}`,
    负责人: String(profile['负责人'] || 'system'),
    生效版本: version,
    附注: `由${profile['剖面名称']}确认时自动生成`,
    status: '草稿',
    pending: true,
    abnormal: false,
  }
}

/**
 * 确认剖面（重构后）。
 * 剖面状态与基线联动分两次落盘：剖面先写，写失败整笔退回、无部分提交；
 * 剖面写成功而基线写失败时，把确认所用的原观察快照放进独立复测清单，
 * 复测者可从性能基线模块凭该份实际浏览器观察重跑。
 */
export function confirmProfile(profileId: number): ActionResult {
  const rows = listRows(PROFILE_MODULE)
  const index = rows.findIndex((row) => Number(row.id) === profileId)
  if (index < 0) {
    return { ok: false, message: `没有找到编号为 ${profileId} 的剖析剖面` }
  }

  const updated: EntryRow = {
    ...rows[index],
    status: CONFIRMED_STATUS,
    pending: false,
    abnormal: false,
  }
  const next = [...rows]
  next[index] = updated
  const version = String(updated['生效版本'] || '').trim()

  try {
    saveRows(PROFILE_MODULE, next)
  } catch (error) {
    // 剖面本身未落盘：没有任何部分提交，明确退回，用原观察重新提交即可。
    return {
      ok: false,
      message: `剖面确认保存失败：${describe(error)}。本次确认已退回，请用原观察重新提交`,
    }
  }

  // 无生效版本时维持既有行为：只确认剖面，不联动基线。
  if (!version) {
    return { ok: true, message: '剖析剖面已确认剖面，当前状态「已确认」' }
  }

  // 同版本基线已存在：与既有行为一致，无需新增。
  const baselineEntry = buildBaselineFromConfirmation(updated)
  if (!baselineEntry) {
    return { ok: true, message: '剖析剖面已确认剖面，当前状态「已确认」' }
  }

  try {
    const baselines = listRows(BASELINE_MODULE)
    saveRows(BASELINE_MODULE, [...baselines, baselineEntry])
    return { ok: true, message: '剖析剖面已确认剖面，当前状态「已确认」' }
  } catch (error) {
    return queueFailure(updated, version, describe(error))
  }
}

function queueFailure(profile: EntryRow, version: string, reason: string): ActionResult {
  const confirmationKey = makeConfirmationKey(Number(profile.id))
  const pending: PendingConfirmation = {
    confirmationKey,
    profileId: Number(profile.id),
    // 留存确认那一刻的原观察快照，复测只认这份数据。
    profileSnapshot: profile,
    baseline: {
      version,
      owner: String(profile['负责人'] || 'system'),
      profileName: String(profile['剖面名称'] || ''),
      indicator: AUTO_INDICATOR,
    },
    status: '待复测',
    queuedAt: now(),
    lastReplayAt: null,
    lastError: reason,
    attempts: 0,
  }
  const persisted = enqueuePendingConfirmation(pending)
  const queueNote = persisted ? '' : '（复测凭据仅本会话留底，请立即处理）'
  return {
    ok: false,
    pendingConfirmationKey: confirmationKey,
    message:
      `剖面已确认，但性能基线写入失败（${reason}）。已列入性能基线复测清单${queueNote}，` +
      '可从该份实际浏览器观察重跑补写；无法补写时须明确退回后用原观察重新提交。',
  }
}

/** 检查原复查保留的那笔剖面观察是否仍在、且未被同路径的后续数据覆盖。 */
function inspectKeptIntact(pending: PendingConfirmation): { keptIntact: boolean; reason?: string } {
  const profiles = listRows(PROFILE_MODULE)
  const current = profiles.find((row) => Number(row.id) === pending.profileId)
  if (!current) {
    return { keptIntact: false, reason: `剖面 ${pending.profileId} 已不存在，原观察未保留` }
  }
  for (const field of OBSERVATION_FIELDS) {
    if (String(current[field] ?? '') !== String(pending.profileSnapshot[field] ?? '')) {
      return { keptIntact: false, reason: `字段「${field}」与确认时的原观察不一致，原观察已被覆盖` }
    }
  }
  if (String(current.status) !== CONFIRMED_STATUS) {
    return { keptIntact: false, reason: `剖面当前状态为「${current.status}」，不再是已确认的原观察` }
  }
  return { keptIntact: true }
}

/**
 * 从性能基线模块重跑一笔挂起确认。
 * 先验原观察完整性，再做幂等判断，最后只把基线这一笔合并写回存储，
 * 不触碰另一笔大体量观测、当前大样本或其他确认的同路径数据。
 */
export function replayConfirmation(confirmationKey: string): ConfirmationReplayResult {
  const pending = getPendingConfirmation(confirmationKey)
  if (!pending) {
    return {
      ok: false,
      status: '已退回',
      message: '没有找到该笔确认复测凭据',
      keptIntact: false,
      baselineLanded: false,
    }
  }
  if (pending.status === '补写成功') {
    return {
      ok: true,
      status: '补写成功',
      message: '该笔性能基线已落地，无需重复补写',
      keptIntact: inspectKeptIntact(pending).keptIntact,
      baselineLanded: true,
    }
  }

  const intact = inspectKeptIntact(pending)
  if (!intact.keptIntact) {
    updatePendingConfirmation(confirmationKey, {
      status: '已退回',
      lastReplayAt: now(),
      lastError: intact.reason,
      attempts: pending.attempts + 1,
    })
    return {
      ok: false,
      status: '已退回',
      message: `${intact.reason}。本次确认必须退回，请用原观察重新提交`,
      keptIntact: false,
      baselineLanded: false,
    }
  }

  // 幂等：同版本基线已在存储里（含另一笔观测后来写入的同版本），直接结案，不覆盖。
  const baselines = listRows(BASELINE_MODULE)
  if (baselines.some((row) => String(row['基线版本'] || '') === pending.baseline.version)) {
    updatePendingConfirmation(confirmationKey, {
      status: '补写成功',
      lastReplayAt: now(),
      lastError: null,
      attempts: pending.attempts + 1,
    })
    return {
      ok: true,
      status: '补写成功',
      message: '同版本性能基线已在存储中，确认复测结案',
      keptIntact: true,
      baselineLanded: true,
    }
  }

  const baselineEntry = buildBaselineFromConfirmation(pending.profileSnapshot)
  if (!baselineEntry) {
    // 防御性分支：正常已被上面的同版本判断覆盖。
    updatePendingConfirmation(confirmationKey, {
      status: '补写成功',
      lastReplayAt: now(),
      lastError: null,
      attempts: pending.attempts + 1,
    })
    return {
      ok: true,
      status: '补写成功',
      message: '同版本性能基线已存在，确认复测结案',
      keptIntact: true,
      baselineLanded: true,
    }
  }

  try {
    // 以存储里的最新基线列表为基准合并，只补自己这一笔。
    const currentBaselines = listRows(BASELINE_MODULE)
    persistModuleMerge(BASELINE_MODULE, [...currentBaselines, baselineEntry])
  } catch (error) {
    const reason = describe(error)
    updatePendingConfirmation(confirmationKey, {
      lastReplayAt: now(),
      lastError: reason,
      attempts: pending.attempts + 1,
    })
    return {
      ok: false,
      status: '待复测',
      message:
        `基线补写仍失败：${reason}。原观察保持完好，可稍后继续补写；` +
        '若存储持续不足，须明确退回后用原观察重新提交',
      keptIntact: true,
      baselineLanded: false,
    }
  }

  updatePendingConfirmation(confirmationKey, {
    status: '补写成功',
    lastReplayAt: now(),
    lastError: null,
    attempts: pending.attempts + 1,
  })
  return {
    ok: true,
    status: '补写成功',
    message: '原性能基线已按原观察补写落地，确认复测完成',
    keptIntact: true,
    baselineLanded: true,
  }
}

/** 明确退回：只标记复测凭据，不改写任何已落盘的真实测量，之后用原观察重新提交。 */
export function rejectConfirmation(confirmationKey: string, reason: string): ConfirmationReplayResult {
  const pending = getPendingConfirmation(confirmationKey)
  if (!pending) {
    return {
      ok: false,
      status: '已退回',
      message: '没有找到该笔确认复测凭据',
      keptIntact: false,
      baselineLanded: false,
    }
  }
  updatePendingConfirmation(confirmationKey, {
    status: '已退回',
    lastReplayAt: now(),
    lastError: reason || '复测者明确退回',
    attempts: pending.attempts + 1,
  })
  return {
    ok: true,
    status: '已退回',
    message: '本次确认已明确退回，请用原观察重新提交',
    keptIntact: inspectKeptIntact(pending).keptIntact,
    baselineLanded: false,
  }
}
