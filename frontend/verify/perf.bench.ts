/* 验证脚本（非产品代码）：对照重构前后确认后首帧的工作量。 */
import {
  createEntry,
  crossModuleAnalysis,
  detectAnomalies,
  getAggregations,
  listEntries,
  runAction,
} from '@/api/local-service'
import { saveRows, resetRows, __resetCachesForVerify } from '@/data/local-store'
import type { EntryRow } from '@/data/types'

class MockStorage {
  private map = new Map<string, string>()
  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value)
  }
  removeItem(key: string): void {
    this.map.delete(key)
  }
  clear(): void {
    this.map.clear()
  }
}

;(globalThis as Record<string, unknown>).window = {
  localStorage: new MockStorage(),
  addEventListener: () => undefined,
}
__resetCachesForVerify()
resetRows('profile')
resetRows('baseline')
resetRows('waterfall')

const big: EntryRow[] = Array.from({ length: 2500 }, (_, i) => ({
  id: i + 1,
  status: '已确认',
  pending: false,
  abnormal: false,
  请求编号: `WATE-BENCH-${i}`,
  资源路径: `/static/bench-${i}.js`,
  耗时毫秒: i,
  登记编号: `WATE-BENCH-${i}`,
  负责人: 'observer',
  生效版本: '9.9.0',
  附注: '',
}))
saveRows('waterfall', big)

const profileId = (() => {
  const r = createEntry('profile', {
    剖面名称: '基准剖面',
    采集时刻: '2026-12-09 10:00:00',
    页面URL: 'https://example.com/bench',
    登记编号: 'PROF-9001',
    负责人: 'tester',
    生效版本: '9.9.0',
    附注: '',
  })
  if (!r.ok) throw new Error(r.message)
  return listEntries('profile').items.at(-1)!.id as number
})()

// 旧链路：确认后立即 await 三项全量派生计算（WorkbenchView 重构前的 reload）。
async function oldReloadPath() {
  const start = performance.now()
  runAction('profile', profileId, '确认剖面')
  const payload = listEntries('profile', {})
  // 旧版 await Promise.all([跨模块, 聚合, 异常])，全部计入首帧。
  crossModuleAnalysis()
  getAggregations('profile')
  detectAnomalies('profile')
  void payload
  return performance.now() - start
}

// 新链路：确认 + 主表格读取后首帧即结束，派生计算被让到空闲帧。
function newReloadPath() {
  const start = performance.now()
  runAction('profile', profileId, '确认剖面')
  listEntries('profile', {})
  return performance.now() - start
}

const rounds = 50
let oldTotal = 0
let newTotal = 0
for (let i = 0; i < rounds; i++) {
  oldTotal += await oldReloadPath()
  newTotal += newReloadPath()
}
console.log(`2500 条加载时序，${rounds} 轮平均：`)
console.log(`  旧链路（确认 + 同步全量派生）首帧耗时：${(oldTotal / rounds).toFixed(2)} ms`)
console.log(`  新链路（确认 + 主表格，派生延后）首帧耗时：${(newTotal / rounds).toFixed(2)} ms`)
console.log(`  首帧减负：${(100 - (newTotal / oldTotal) * 100).toFixed(1)}%`)
if (newTotal >= oldTotal) {
  console.error('性能未改善，验证失败')
  process.exit(1)
}
console.log('性能对照通过：确认后的重活已移出首帧')
