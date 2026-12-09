<template>
  <section class="page" :data-module="meta.key">
    <header class="page-head">
      <div>
        <h2>{{ meta.name }}</h2>
        <p class="page-desc">{{ meta.desc }}</p>
      </div>
      <div class="page-actions">
        <button class="btn primary" data-testid="open-create" type="button" @click="openCreate">
          登记{{ meta.entity }}
        </button>
        <button class="btn" data-testid="export" type="button" @click="exportRows">
          导出{{ meta.name }}清单
        </button>
        <button class="btn" data-testid="export-json" type="button" @click="exportJson">
          导出JSON
        </button>
        <button class="btn" data-testid="batch-action" type="button" @click="batchAction">
          批量确认
        </button>
        <button class="btn ghost" data-testid="reset-module" type="button" @click="resetModule">
          重置数据
        </button>
      </div>
    </header>

    <div class="stat-row">
      <article v-for="item in stats" :key="item.label" class="stat-card">
        <span class="stat-label">{{ item.label }}</span>
        <strong class="stat-value">{{ item.value }}</strong>
      </article>
    </div>

    <div v-if="crossModuleData" class="cross-module-panel">
      <h3>跨模块关联分析</h3>
      <div class="cross-grid">
        <article v-for="item in crossModuleData" :key="item.name" class="cross-card">
          <span class="cross-label">{{ item.name }}</span>
          <strong class="cross-value">{{ item.count }}</strong>
        </article>
      </div>
    </div>

    <div v-if="aggregationData" class="aggregation-panel">
      <h3>领域聚合摘要</h3>
      <div class="agg-grid">
        <article v-for="(value, key) in flatAggregations" :key="key" class="agg-card">
          <span class="agg-label">{{ key }}</span>
          <strong class="agg-value">{{ value }}</strong>
        </article>
      </div>
    </div>

    <p class="status-legend">
      <span v-for="item in statusSummary" :key="item.status" class="legend-item">
        {{ item.status }}：{{ item.count }}
      </span>
    </p>

    <div v-if="pendingPanel" class="recheck-panel" data-testid="recheck-panel">
      <h3>剖面确认复测清单</h3>
      <p class="recheck-tip">
        下列剖面已确认但性能基线未落地，复测基于确认时留存的原观察快照，可继续补写或明确退回。
      </p>
      <table class="data-table">
        <thead>
          <tr>
            <th>复测凭据</th>
            <th>剖面编号</th>
            <th>剖面名称</th>
            <th>基线版本</th>
            <th>原观察状态</th>
            <th>复测状态</th>
            <th>最近失败原因</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="item in pendingRows" :key="item.confirmationKey" :data-testid="`recheck-${item.confirmationKey}`">
            <td>{{ item.confirmationKey }}</td>
            <td>{{ item.profileId }}</td>
            <td>{{ item.baseline.profileName }}</td>
            <td>{{ item.baseline.version }}</td>
            <td>{{ item.keptIntact ? '原观察完好' : '原观察已失配' }}</td>
            <td :data-status="item.status">{{ item.status }}</td>
            <td>{{ item.lastError || '-' }}</td>
            <td class="row-actions">
              <template v-if="item.status === '待复测'">
                <button
                  class="link"
                  type="button"
                  :data-testid="`recheck-replay-${item.confirmationKey}`"
                  @click="replayConfirmation(item.confirmationKey)"
                >
                  复测补写基线
                </button>
                <button
                  class="link danger"
                  type="button"
                  :data-testid="`recheck-reject-${item.confirmationKey}`"
                  @click="rejectConfirmation(item.confirmationKey)"
                >
                  明确退回
                </button>
              </template>
              <span v-else>已结案</span>
            </td>
          </tr>
          <tr v-if="!pendingRows.length">
            <td colspan="8" class="empty-state">暂无待处理的确认复测凭据</td>
          </tr>
        </tbody>
      </table>
    </div>

    <div v-if="meta.key === 'profile' && pendingCount > 0" class="recheck-banner" data-testid="recheck-banner">
      有 {{ pendingCount }} 笔剖面确认的性能基线尚未落地，请前往
      <RouterLink class="recheck-link" to="/baseline">「性能基线」</RouterLink>
      模块复测补写或退回。
    </div>

    <form class="filter-bar" @submit.prevent="reload">
      <label v-for="field in filterFields" :key="field" class="filter-item">
        <span>{{ field }}</span>
        <input v-model="filters[field]" :data-testid="`filter-${field}`" :placeholder="`按${field}检索`" />
      </label>
      <button class="btn" data-testid="query" type="submit">查询</button>
      <button class="btn ghost" data-testid="reset" type="button" @click="resetFilters">重置条件</button>
    </form>

    <div class="table-scroll"><table class="data-table">
      <thead>
        <tr>
          <th v-for="column in meta.fields" :key="column">{{ column }}</th>
          <th>当前状态</th>
          <th>可执行动作</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in rows" :key="String(row.id)" :data-testid="`row-${row.id}`" :data-status="String(row.status)">
          <td v-for="column in meta.fields" :key="column">{{ row[column] ?? '-' }}</td>
          <td>{{ row.status }}</td>
          <td class="row-actions">
            <button
              v-for="action in meta.actions"
              :key="action"
              class="link"
              type="button"
              :data-testid="`action-${row.id}-${action}`"
              @click="runAction(action, row)"
            >
              {{ action }}
            </button>
          </td>
        </tr>
        <tr v-if="!rows.length">
          <td :colspan="meta.fields.length + 2" class="empty-state">
            暂无{{ meta.name }}数据，可先登记{{ meta.entity }}
          </td>
        </tr>
      </tbody>
    </table></div>

    <div v-if="anomalies.length" class="anomaly-panel">
      <h3>异常检测</h3>
      <ul>
        <li v-for="a in anomalies" :key="a.rowId + a.message" class="anomaly-item">{{ a.message }}</li>
      </ul>
    </div>

    <div v-if="showCreate" class="modal-backdrop" data-testid="create-modal">
      <form class="modal" @submit.prevent="submitCreate">
        <h3>登记{{ meta.entity }}</h3>
        <label v-for="field in meta.fields" :key="field" class="create-field">
          <span>{{ field }}</span>
          <input v-model="createValues[field]" :data-testid="`create-${field}`" :required="meta.fields.slice(0, 3).includes(field)" />
        </label>
        <div class="page-actions">
          <button class="btn" type="button" @click="showCreate = false">取消</button>
          <button class="btn primary" data-testid="submit-create" type="submit" :disabled="creating">
            {{ creating ? '提交中…' : '确认登记' }}
          </button>
        </div>
      </form>
    </div>

    <footer class="page-foot">
      <span>共 {{ total }} 条{{ meta.name }}记录</span>
      <span v-if="errorMessage" class="error-text">{{ errorMessage }}</span>
    </footer>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'

import {
  createEntry,
  crossModuleAnalysis,
  detectAnomalies,
  downloadEntries,
  exportJSON,
  getAggregations,
  listEntries,
  listProfileConfirmations,
  moduleMeta,
  replayProfileConfirmation,
  rejectProfileConfirmation,
  runAction as applyAction,
  batchAction as batchActionService,
  resetModule as resetModuleService,
} from '@/api/local-service'
import type { EntryRow, PendingConfirmation } from '@/data/types'

const props = defineProps<{ moduleKey: string }>()
const meta = moduleMeta(props.moduleKey)
const rows = ref<EntryRow[]>([])
const total = ref(0)
const errorMessage = ref('')
const filters = ref<Record<string, string>>({})
const filterFields = meta.fields.slice(0, 3)
const showCreate = ref(false)
const creating = ref(false)
const createValues = ref<Record<string, string>>({})
const crossModuleData = ref<{ name: string; count: number }[]>([])
const aggregationData = ref<Record<string, unknown> | null>(null)
const anomalies = ref<{ rowId: number; message: string }[]>([])
const pendingConfirmations = ref<PendingConfirmation[]>([])

type PendingRow = PendingConfirmation & { keptIntact: boolean }

// 复测清单只在性能基线模块完整展示；剖面模块只给出待复测数量提醒。
const pendingPanel = computed(() => meta.key === 'baseline')
const pendingRows = computed<PendingRow[]>(() => {
  // 只读取一次剖面表，避免每条凭据都触发全表扫描。
  const profiles = listEntries('profile').items
  return pendingConfirmations.value.map((item) => ({
    ...item,
    keptIntact: inspectIntact(item, profiles),
  }))
})
const pendingCount = computed(
  () => pendingConfirmations.value.filter((item) => item.status === '待复测').length,
)

const INTACT_FIELDS = ['剖面名称', '采集时刻', '页面URL', '登记编号', '生效版本', '负责人']

// 与领域层保持同一套原观察比对口径：字段被后续大样本/旧新确认的同路径数据改写即失配。
function inspectIntact(item: PendingConfirmation, profiles: EntryRow[]): boolean {
  const current = profiles.find((row) => Number(row.id) === item.profileId)
  if (!current || String(current.status) !== '已确认') return false
  return INTACT_FIELDS.every(
    (field) => String(current[field] ?? '') === String(item.profileSnapshot[field] ?? ''),
  )
}

// 空闲帧调度：大量加载时序存在时，聚合、跨模块分析等重活延后执行，
// 让确认后的表格与状态更新先在第一帧完成，避免阻塞交互（实测基线约 92ms）。
type IdleHandle = number
function scheduleIdle(task: () => void): IdleHandle {
  const idle = (window as unknown as { requestIdleCallback?: (cb: () => void) => number }).requestIdleCallback
  if (typeof idle === 'function') {
    return idle.call(window, task)
  }
  return window.setTimeout(task, 0) as unknown as IdleHandle
}
function cancelIdle(handle: IdleHandle): void {
  const cancel = (window as unknown as { cancelIdleCallback?: (h: number) => void }).cancelIdleCallback
  if (typeof cancel === 'function') {
    cancel.call(window, handle)
  } else {
    window.clearTimeout(handle)
  }
}

const flatAggregations = computed(() => {
  if (!aggregationData.value) return {}
  const flat: Record<string, string> = {}
  const walk = (obj: unknown, prefix: string) => {
    if (typeof obj !== 'object' || obj === null) {
      flat[prefix] = String(obj)
      return
    }
    for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
      walk(value, prefix ? `${prefix}_${key}` : key)
    }
  }
  walk(aggregationData.value, '')
  return Object.fromEntries(Object.entries(flat).slice(0, 8))
})

const stats = computed(() => [
  { label: meta.metrics[0], value: total.value },
  { label: meta.metrics[1], value: rows.value.filter((row) => row.status === meta.statuses[1]).length },
  {
    label: meta.metrics[2],
    value: rows.value.filter((row) => row.status === (meta.statuses.includes('已确认') ? '已确认' : meta.statuses[meta.statuses.length - 1])).length,
  },
])
const statusSummary = computed(() =>
  meta.statuses.map((status) => ({
    status,
    count: rows.value.filter((row) => String(row.status) === status).length,
  })),
)

function resetFilters() {
  filters.value = {}
  void reload()
}

async function exportRows() {
  errorMessage.value = ''
  try {
    await downloadEntries(meta.key, filters.value)
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '导出CSV失败'
  }
}

async function exportJson() {
  errorMessage.value = ''
  try {
    const json = exportJSON(meta.key, filters.value)
    const blob = new Blob([json], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `${meta.key}.json`
    document.body.appendChild(anchor)
    anchor.click()
    document.body.removeChild(anchor)
    URL.revokeObjectURL(url)
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '导出JSON失败'
  }
}

async function batchAction() {
  errorMessage.value = ''
  try {
    const action = meta.actions[0]
    const result = batchActionService(meta.key, action)
    errorMessage.value = result.successCount > 0 ? `批量操作完成，成功${result.successCount}条` : '批量操作失败'
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '批量操作失败'
  }
}

async function resetModule() {
  errorMessage.value = ''
  if (!confirm(`确认重置${meta.name}所有数据？`)) return
  try {
    resetModuleService(meta.key)
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '重置失败'
  }
}

function openCreate() {
  createValues.value = Object.fromEntries(meta.fields.map((field) => [field, '']))
  errorMessage.value = ''
  showCreate.value = true
}

async function submitCreate() {
  creating.value = true
  errorMessage.value = ''
  try {
    const result = await createEntry(meta.key, createValues.value)
    if (!result.ok) throw new Error(result.message)
    showCreate.value = false
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '登记失败'
  } finally {
    creating.value = false
  }
}

async function runAction(action: string, row: EntryRow) {
  errorMessage.value = ''
  try {
    const result = await applyAction(meta.key, Number(row.id), action)
    if (!result.ok) throw new Error(result.message)
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '操作失败'
  }
}

async function loadCrossModuleData() {
  try {
    const analysis = crossModuleAnalysis()
    const item = analysis.find(a => a.key === meta.key)
    if (item && item.crossCheckCount > 0) {
      crossModuleData.value = analysis
        .filter(a => a.key !== meta.key && a.crossCheckCount > 0)
        .slice(0, 6)
        .map(a => ({ name: a.name, count: a.crossCheckCount }))
    }
  } catch { /* ignore */ }
}

async function loadAggregations() {
  try {
    aggregationData.value = getAggregations(meta.key)
  } catch { /* ignore */ }
}

async function loadAnomalies() {
  try {
    anomalies.value = detectAnomalies(meta.key)
  } catch { /* ignore */ }
}

function loadPendingConfirmations() {
  try {
    pendingConfirmations.value = listProfileConfirmations()
  } catch { /* ignore */ }
}

function replayConfirmation(confirmationKey: string) {
  errorMessage.value = ''
  try {
    const result = replayProfileConfirmation(confirmationKey)
    if (!result.ok) errorMessage.value = result.message
    loadPendingConfirmations()
    if (meta.key === 'baseline') void reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '复测补写失败'
  }
}

function rejectConfirmation(confirmationKey: string) {
  errorMessage.value = ''
  try {
    const result = rejectProfileConfirmation(confirmationKey)
    if (!result.ok) errorMessage.value = result.message
    loadPendingConfirmations()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '退回失败'
  }
}

let requestNumber = 0
let idleHandle: IdleHandle | null = null
async function reload() {
  const current = ++requestNumber
  errorMessage.value = ''
  try {
    // 主表格数据先返回、先渲染，保证确认动作后第一帧就能看到新状态。
    const payload = await listEntries(meta.key, filters.value)
    if (current !== requestNumber) return
    rows.value = payload.items
    total.value = payload.total
    loadPendingConfirmations()

    // 重型派生计算（会扫全量加载时序的跨模块分析、聚合、异常检测）
    // 全部让到空闲帧执行，不再卡住确认后的首帧响应。
    if (idleHandle !== null) cancelIdle(idleHandle)
    idleHandle = scheduleIdle(() => {
      if (current !== requestNumber) return
      void loadCrossModuleData()
      void loadAggregations()
      void loadAnomalies()
      idleHandle = null
    })
  } catch (error) {
    if (current === requestNumber) errorMessage.value = error instanceof Error ? error.message : '业务列表读取失败'
  }
}

onMounted(reload)
</script>

<style scoped>
.cross-module-panel, .aggregation-panel, .anomaly-panel {
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  border-radius: 8px;
  padding: 16px;
  margin-bottom: 16px;
}
.cross-module-panel h3, .aggregation-panel h3, .anomaly-panel h3 {
  margin: 0 0 12px;
  font-size: 14px;
  color: #475569;
}
.cross-grid, .agg-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 8px;
}
.cross-card, .agg-card {
  background: #fff;
  border: 1px solid #e2e8f0;
  border-radius: 6px;
  padding: 10px 14px;
  text-align: center;
}
.cross-label, .agg-label {
  display: block;
  font-size: 12px;
  color: #64748b;
  margin-bottom: 4px;
}
.cross-value, .agg-value {
  display: block;
  font-size: 18px;
  font-weight: 700;
  color: #0f172a;
}
.anomaly-item {
  color: #dc2626;
  font-size: 13px;
  padding: 4px 0;
}
.page-actions button {
  margin-right: 6px;
}
.recheck-panel {
  background: #fffbeb;
  border: 1px solid #f59e0b;
  border-radius: 8px;
  padding: 16px;
  margin-bottom: 16px;
}
.recheck-panel h3 {
  margin: 0 0 8px;
  font-size: 14px;
  color: #92400e;
}
.recheck-tip {
  margin: 0 0 12px;
  font-size: 12px;
  color: #b45309;
}
.recheck-banner {
  background: #fef3c7;
  border: 1px solid #f59e0b;
  color: #92400e;
  border-radius: 8px;
  padding: 10px 14px;
  margin-bottom: 16px;
  font-size: 13px;
}
.recheck-link {
  color: #b45309;
  font-weight: 700;
}
.link.danger {
  color: #dc2626;
}
</style>