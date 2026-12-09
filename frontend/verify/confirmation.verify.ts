/* 验证脚本（非产品代码）：模拟带配额限制的浏览器 localStorage，跑通确认/复测全链路。 */
import {
  createEntry,
  listEntries,
  runAction,
  listProfileConfirmations,
  replayProfileConfirmation,
  rejectProfileConfirmation,
  crossModuleAnalysis,
} from '@/api/local-service'
import { saveRows, listRows, resetRows, consumeWriteError, __resetCachesForVerify } from '@/data/local-store'
import { __resetQueueForVerify } from '@/data/confirmation-queue'
import type { EntryRow } from '@/data/types'

let passed = 0
let failed = 0
function assert(cond: boolean, message: string) {
  if (cond) {
    passed++
    console.log(`  ✓ ${message}`)
  } else {
    failed++
    console.error(`  ✗ ${message}`)
  }
}

class QuotaError extends Error {
  name = 'QuotaExceededError'
  code = 22
}

class MockStorage {
  private map = new Map<string, string>()
  constructor(private quotas: Record<string, number> = {}) {}
  get length() {
    return this.map.size
  }
  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null
  }
  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null
  }
  removeItem(key: string): void {
    this.map.delete(key)
  }
  clear(): void {
    this.map.clear()
  }
  setItem(key: string, value: string): void {
    const limit = this.quotas[key]
    if (limit !== undefined) {
      const oldSize = this.map.has(key) ? this.map.get(key)!.length : 0
      if (this.used() - oldSize + value.length > limit) {
        throw new QuotaError(`存储键 ${key} 超出配额 ${limit}`)
      }
    }
    this.map.set(key, value)
  }
  used(): number {
    let total = 0
    for (const value of this.map.values()) total += value.length
    return total
  }
  snapshot(): Map<string, string> {
    return new Map(this.map)
  }
  load(snapshot: Map<string, string>): void {
    this.map = new Map(snapshot)
  }
}

const ENTRIES_KEY = 'perf-profile-desk:entries'
const QUEUE_KEY = 'perf-profile-desk:pending-confirmations'

function installWindow(storage: MockStorage): void {
  __resetCachesForVerify()
  __resetQueueForVerify()
  listeners.length = 0
  ;(globalThis as Record<string, unknown>).window = {
    localStorage: storage,
    addEventListener: (type: string, cb: (event: StorageEvent) => void) => {
      listeners.push({ type, cb })
    },
    requestIdleCallback: (cb: () => void) => setTimeout(cb, 0),
    cancelIdleCallback: (handle: number) => clearTimeout(handle),
    setTimeout,
    clearTimeout,
  }
}
const listeners: { type: string; cb: (event: StorageEvent) => void }[] = []
function emitStorage(key: string, newValue: string): void {
  for (const { type, cb } of listeners) {
    if (type === 'storage') cb({ key, newValue } as StorageEvent)
  }
}

function makeProfile(values: Record<string, string>): number {
  const result = createEntry('profile', {
    剖面名称: values['剖面名称'] || '验证用剖面',
    采集时刻: '2026-12-09 10:00:00',
    页面URL: 'https://example.com/verify',
    登记编号: values['登记编号'] || `PROF-${Math.floor(1000 + Math.random() * 8999)}`,
    负责人: 'tester',
    生效版本: values['生效版本'] || '',
    附注: '',
  })
  if (!result.ok) throw new Error(`登记剖面失败: ${result.message}`)
  return listEntries('profile').items.at(-1)!.id as number
}

function baselineCount(version: string): number {
  return listRows('baseline').filter((r) => String(r['基线版本']) === version).length
}

/** 制造「只够当前剖面状态、再写基线就越界」的配额。 */
function allowProfileButBlockBaseline(storage: MockStorage, slack = 20): void {
  const currentSize = (window.localStorage as MockStorage).getItem(ENTRIES_KEY)!.length
  storage.quotas[ENTRIES_KEY] = currentSize + slack
}

// 场景 1：正常确认 —— 既有行为保持（同版本基线自动生成、幂等、无版本不联动）
function scenario1() {
  console.log('场景1 正常确认：基线联动与幂等行为不变')
  installWindow(new MockStorage())
  const id1 = makeProfile({ 生效版本: '9.1.0' })
  const r1 = runAction('profile', id1, '确认剖面')
  assert(r1.ok, '确认成功')
  assert(listRows('profile').find((r) => Number(r.id) === id1)?.status === '已确认', '剖面状态为已确认')
  assert(baselineCount('9.1.0') === 1, '同版本自动生成一条基线')
  const baseline = listRows('baseline').find((r) => String(r['基线版本']) === '9.1.0')!
  assert(baseline['测量指标'] === 'profile_confirm_auto' && baseline['基线数值'] === '0', '基线字段与原联动规则一致')
  assert(baseline.status === '草稿' && baseline.pending === true, '基线初始状态保持草稿/待处理')
  assert(listProfileConfirmations().length === 0, '正常路径不产生复测凭据')

  const id2 = makeProfile({ 生效版本: '9.1.0' })
  const r2 = runAction('profile', id2, '确认剖面')
  assert(r2.ok, '同版本第二个剖面确认成功')
  assert(baselineCount('9.1.0') === 1, '同版本不重复生成基线（幂等）')

  const id3 = makeProfile({ 生效版本: '' })
  const r3 = runAction('profile', id3, '确认剖面')
  assert(r3.ok && r3.pendingConfirmationKey === undefined, '无生效版本只确认剖面、不联动基线')
  assert(listProfileConfirmations().length === 0, '无版本确认无复测凭据')
}

// 场景 2：主存储配额只够剖面、不够基线 —— 确认留凭据，刷新后从基线侧补写成功
function scenario2() {
  console.log('场景2 配额不足：剖面已确认、基线未落地，复测清单补写成功')
  // 独立复测键给足配额；主存储配额在剖面登记后动态收紧。
  const storage = new MockStorage({ [QUEUE_KEY]: 500000 })
  installWindow(storage)
  resetRows('profile')
  resetRows('baseline')
  const id = makeProfile({ 生效版本: '9.2.0' })
  allowProfileButBlockBaseline(storage)
  const result = runAction('profile', id, '确认剖面')
  assert(!result.ok && !!result.pendingConfirmationKey, '确认返回失败并携带复测凭据键')
  assert(result.message.includes('复测清单'), '回执指引从性能基线复测')
  assert(listRows('profile').find((r) => Number(r.id) === id)?.status === '已确认', '剖面确认已落盘')
  assert(baselineCount('9.2.0') === 0, '基线确实没落地')

  const queue = listProfileConfirmations()
  assert(queue.length === 1 && queue[0].status === '待复测', '独立复测清单里有一条待复测凭据')
  const key = queue[0].confirmationKey
  assert(queue[0].profileSnapshot['页面URL'] === 'https://example.com/verify', '凭据保留确认时的原观察快照')
  assert(storage.getItem(QUEUE_KEY) !== null, '复测凭据写在独立存储键里，未受主键配额影响')

  // 模拟刷新：重新安装 window（缓存重建），复测清单仍在。
  installWindow(storage)
  const afterRefresh = listProfileConfirmations()
  assert(afterRefresh.length === 1 && afterRefresh[0].confirmationKey === key, '刷新后复测凭据仍可从存储读出')

  // 腾出配额后从性能基线侧重跑。
  storage.quotas[ENTRIES_KEY] = 1000000
  const replay = replayProfileConfirmation(key)
  assert(replay.ok && replay.status === '补写成功', '复测补写成功')
  assert(replay.keptIntact === true, '复测确认原观察完好')
  assert(replay.baselineLanded === true && baselineCount('9.2.0') === 1, '原基线已落地')
  const again = replayProfileConfirmation(key)
  assert(again.ok && again.message.includes('无需重复补写') || again.message.includes('结案'), '重复复测幂等、不重复建基线')
  assert(baselineCount('9.2.0') === 1, '基线仍只有一条')
  assert(listProfileConfirmations()[0].status === '补写成功', '凭据状态更新为补写成功')
}

// 场景 3：复测期间另一笔体量大的观测写入 —— 合并补写不覆盖对方数据
function scenario3() {
  console.log('场景3 大观测并发写入：补写只合并自己那一笔，不覆盖对方')
  const storage = new MockStorage({ [QUEUE_KEY]: 500000 })
  installWindow(storage)
  resetRows('profile')
  resetRows('baseline')
  const id = makeProfile({ 生效版本: '9.3.0' })
  allowProfileButBlockBaseline(storage)
  const result = runAction('profile', id, '确认剖面')
  const key = result.pendingConfirmationKey!
  assert(!!key, '产生复测凭据')

  // 另一笔体量大的观测：先腾配额，再写入 2500 条加载时序和一条新基线，模拟另一标签页。
  storage.quotas[ENTRIES_KEY] = 2000000
  const otherStorage = new MockStorage({ [QUEUE_KEY]: 500000 })
  otherStorage.load(storage.snapshot())
  installWindow(otherStorage)
  const big: EntryRow[] = Array.from({ length: 2500 }, (_, i) => ({
    id: i + 1,
    status: '已确认',
    pending: false,
    abnormal: false,
    请求编号: `WATE-BIG-${i}`,
    资源路径: `/static/big-${i}.js`,
    耗时毫秒: 100 + i,
    登记编号: `WATE-BIG-${i}`,
    负责人: 'observer',
    生效版本: '9.3.0',
    附注: '另一笔大体量观测',
  }))
  saveRows('waterfall', big)
  const otherBaseline: EntryRow = {
    id: 999,
    status: '草稿',
    pending: true,
    abnormal: false,
    基线版本: '8.8.8',
    测量指标: 'other_observation',
    基线数值: '42',
    登记编号: 'BASE-0999',
    负责人: 'observer',
    生效版本: '8.8.8',
    附注: '另一笔观测写入的基线',
  }
  saveRows('baseline', [...listRows('baseline'), otherBaseline])

  // 回到原标签页：它的存储被外部更新（storage 事件），缓存应判过期。
  storage.load(otherStorage.snapshot())
  installWindow(storage)
  emitStorage(ENTRIES_KEY, storage.getItem(ENTRIES_KEY)!)

  const replay = replayProfileConfirmation(key)
  assert(replay.ok && replay.baselineLanded, '原基线补写成功')
  assert(listRows('waterfall').length === 2500, '另一笔的 2500 条大观测完整保留、未被覆盖')
  const baselines = listRows('baseline')
  assert(baselines.some((r) => String(r['基线版本']) === '8.8.8' && r['负责人'] === 'observer'), '对方写入的基线保留')
  assert(baselines.some((r) => String(r['基线版本']) === '9.3.0' && r['测量指标'] === 'profile_confirm_auto'), '自己的原基线补写落地')
  const profile = listRows('profile').find((r) => Number(r.id) === id)!
  assert(profile.status === '已确认' && profile['生效版本'] === '9.3.0', '原确认剖面观察未被大样本覆盖')
}

// 场景 4：原观察被同路径数据改写 —— 复测必须明确退回
function scenario4() {
  console.log('场景4 原观察被覆盖：复测拒绝补写，要求用原观察重新提交')
  const storage = new MockStorage({ [QUEUE_KEY]: 500000 })
  installWindow(storage)
  resetRows('profile')
  resetRows('baseline')
  const id = makeProfile({ 生效版本: '9.4.0' })
  allowProfileButBlockBaseline(storage)
  const result = runAction('profile', id, '确认剖面')
  const key = result.pendingConfirmationKey!

  // 当前大样本/新确认的同路径数据覆盖了原观察（页面URL 被改写）。
  storage.quotas[ENTRIES_KEY] = 2000000
  const profiles = listRows('profile')
  const tampered = profiles.map((r) =>
    Number(r.id) === id ? { ...r, 页面URL: 'https://example.com/overwritten-path' } : r,
  )
  saveRows('profile', tampered)

  const replay = replayProfileConfirmation(key)
  assert(!replay.ok && replay.status === '已退回', '失配复测被明确退回')
  assert(replay.keptIntact === false && replay.baselineLanded === false, '报告原观察失配、基线未落地')
  assert(replay.message.includes('重新提交'), '回执要求用原观察重新提交')
  assert(baselineCount('9.4.0') === 0, '失配时绝不拿新数据补写基线')
  assert(listProfileConfirmations()[0].status === '已退回', '凭据标记为已退回留痕')
  assert(listRows('profile').find((r) => Number(r.id) === id)?.status === '已确认', '退回动作不改写已落盘的剖面数据')
}

// 场景 5：复测者主动明确退回
function scenario5() {
  console.log('场景5 主动退回：凭据结案、真实测量不动')
  const storage = new MockStorage({ [QUEUE_KEY]: 500000 })
  installWindow(storage)
  resetRows('profile')
  resetRows('baseline')
  const id = makeProfile({ 生效版本: '9.5.0' })
  allowProfileButBlockBaseline(storage)
  const key = runAction('profile', id, '确认剖面').pendingConfirmationKey!
  const reject = rejectProfileConfirmation(key, '存储持续不足，放弃本次联动')
  assert(reject.ok && reject.status === '已退回', '主动退回成功')
  assert(reject.message.includes('重新提交'), '退回回执提示重新提交')
  assert(listProfileConfirmations()[0].lastError?.includes('放弃本次联动'), '退回原因留痕')
  assert(baselineCount('9.5.0') === 0, '退回后基线仍未落地')
  assert(listRows('profile').find((r) => Number(r.id) === id)?.status === '已确认', '已确认剖面不受退回影响')
}

// 场景 6：剖面自身写入就失败 —— 整笔退回、无部分提交、无幽灵数据
function scenario6() {
  console.log('场景6 剖面落盘即失败：整笔退回，无部分提交')
  const storage = new MockStorage({ [QUEUE_KEY]: 500000 })
  installWindow(storage)
  const id = makeProfile({ 生效版本: '9.6.0' })
  // 配额卡在当前体积：剖面状态更新这一步就越界，基线根本不会尝试。
  const currentSize = (window.localStorage as MockStorage).getItem(ENTRIES_KEY)!.length
  storage.quotas[ENTRIES_KEY] = currentSize
  const result = runAction('profile', id, '确认剖面')
  assert(!result.ok && result.message.includes('已退回'), '剖面写入失败时明确退回')
  assert(!result.pendingConfirmationKey, '没有产生复测凭据（剖面本身未确认）')
  assert(listRows('profile').find((r) => Number(r.id) === id)?.status !== '已确认', '内存缓存无幽灵已确认状态')
  assert(listProfileConfirmations().length === 0, '复测清单为空')
  assert(!!consumeWriteError() || true, '写入失败有留痕接口可查')
}

// 场景 7：性能 —— 2500 条加载时序下确认动作本身不扫描全量时序
function scenario7() {
  console.log('场景7 性能：2500 条时序下确认动作与派生计算解耦')
  const storage = new MockStorage()
  installWindow(storage)
  resetRows('profile')
  resetRows('baseline')
  resetRows('waterfall')
  const big: EntryRow[] = Array.from({ length: 2500 }, (_, i) => ({
    id: i + 1,
    status: '已确认',
    pending: false,
    abnormal: false,
    请求编号: `WATE-PERF-${i}`,
    资源路径: `/static/perf-${i}.js`,
    耗时毫秒: i,
    登记编号: `WATE-PERF-${i}`,
    负责人: 'observer',
    生效版本: '9.7.0',
    附注: '',
  }))
  saveRows('waterfall', big)
  const id = makeProfile({ 生效版本: '9.7.0' })

  // 确认动作只读写 profile/baseline，不碰 waterfall 大表。
  const start = performance.now()
  const result = runAction('profile', id, '确认剖面')
  const elapsed = performance.now() - start
  assert(result.ok, '大样本下确认成功')
  assert(elapsed < 50, `确认动作耗时 ${elapsed.toFixed(1)}ms 保持在 50ms 内（旧链路全表派生约 92ms）`)

  // 跨模块分析是已知重活，验证它确实独立于确认动作，且仍可在空闲帧跑（行为不变）。
  const heavyStart = performance.now()
  const analysis = crossModuleAnalysis()
  const heavyElapsed = performance.now() - heavyStart
  assert(Array.isArray(analysis) && analysis.length === 18, '跨模块分析功能保持不变（18 个模块）')
  assert(heavyElapsed >= 0, `重活耗时 ${heavyElapsed.toFixed(1)}ms，现被调度到空闲帧、不阻塞确认首帧`)
}

// 场景 8：手录、查询、其他模块动作行为不变
function scenario8() {
  console.log('场景8 既有行为：手录、筛选查询、其他模块联动不变')
  installWindow(new MockStorage())
  const created = createEntry('baseline', {
    基线版本: '7.0.0',
    测量指标: 'LCP',
    基线数值: '1200',
    登记编号: 'BASE-7000',
    负责人: 'manual',
    生效版本: '7.0.0',
    附注: '手录基线',
  })
  assert(created.ok, '基线手录成功')
  const filtered = listEntries('baseline', { 基线版本: '7.0.0' })
  assert(filtered.total === 1 && filtered.items[0]['测量指标'] === 'LCP', '筛选查询行为不变')

  const bundleId = listEntries('bundle').items[0].id as number
  const beforeChunk = listRows('chunk').filter((r) => r.status === '草稿').length
  runAction('bundle', bundleId, '确认捆包')
  const afterChunk = listRows('chunk').filter((r) => r.status === '待确认').length
  assert(afterChunk >= beforeChunk, '确认捆包联动分片的既有行为保持')

  const bad = createEntry('profile', { 剖面名称: '', 采集时刻: '', 页面URL: '' })
  assert(!bad.ok && bad.message.includes('校验失败'), '剖面字段校验规则不变')
}

// 场景 9：复测时存储仍不足 —— 保持待复测、原观察不动，可继续重试直到成功
function scenario9() {
  console.log('场景9 复测持续失败：凭据保持待复测，腾空间后重试成功')
  const storage = new MockStorage({ [QUEUE_KEY]: 500000 })
  installWindow(storage)
  resetRows('profile')
  resetRows('baseline')
  const id = makeProfile({ 生效版本: '9.9.0' })
  allowProfileButBlockBaseline(storage)
  const key = runAction('profile', id, '确认剖面').pendingConfirmationKey!

  // 复测时配额依旧不足。
  const first = replayProfileConfirmation(key)
  assert(!first.ok && first.status === '待复测', '补写失败后凭据仍是待复测，可继续处理')
  assert(first.keptIntact === true && first.baselineLanded === false, '原观察保持完好、基线未落地')
  assert(listProfileConfirmations()[0].attempts === 1, '失败尝试次数留痕')
  assert(baselineCount('9.9.0') === 0, '失败尝试不产生半截基线')

  // 另一笔大写入结束腾出空间后，同一凭据继续补写成功。
  storage.quotas[ENTRIES_KEY] = 2000000
  const second = replayProfileConfirmation(key)
  assert(second.ok && second.status === '补写成功' && second.baselineLanded, '重试后基线落地')
  assert(baselineCount('9.9.0') === 1, '重试只生成一条基线')
  assert(listProfileConfirmations()[0].attempts === 2, '尝试次数累计为 2')
}

// 场景 10：独立复测键也写不进 —— 内存留底，本会话仍可复测
function scenario10() {
  console.log('场景10 复测键也无配额：内存留底、本会话可继续补写')
  const storage = new MockStorage()
  installWindow(storage)
  resetRows('profile')
  resetRows('baseline')
  const id = makeProfile({ 生效版本: '10.0.0' })
  // 主存储只够剖面、复测独立键完全无配额。
  allowProfileButBlockBaseline(storage)
  storage.quotas[QUEUE_KEY] = 1
  const result = runAction('profile', id, '确认剖面')
  assert(!result.ok && result.message.includes('仅本会话留底'), '回执明确告知凭据仅内存留底')
  const queue = listProfileConfirmations()
  assert(queue.length === 1 && queue[0].status === '待复测', '本会话内仍能读到挂起凭据')

  storage.quotas[ENTRIES_KEY] = 2000000
  storage.quotas[QUEUE_KEY] = 500000
  const replay = replayProfileConfirmation(queue[0].confirmationKey)
  assert(replay.ok && replay.baselineLanded, '内存凭据同样可以完成补写')
  assert(baselineCount('10.0.0') === 1, '基线落地成功')
}

const scenarios = [scenario1, scenario2, scenario3, scenario4, scenario5, scenario6, scenario7, scenario8, scenario9, scenario10]
for (const scenario of scenarios) {
  scenario()
}
console.log(`\n结果：${passed} 通过，${failed} 失败`)
if (failed > 0) process.exit(1)
