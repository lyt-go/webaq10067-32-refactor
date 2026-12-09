# 性能剖析分析台

登记性能剖析剖面，核对操作前后的资源传输时间序列及脚本加载差异。

界面使用 Vue 3 + Vite + TypeScript。业务数据由
`frontend/src/data/` 下的本地数据层提供：首次打开用示例数据播种，之后的登记、筛选与状态流转
结果都持久化在浏览器 `localStorage` 里，刷新或重开浏览器都还在。dev server 已关掉自动打开页面，
启动后按终端打印的地址手工打开。

## 目录结构

```text
.
├── frontend/                 Vue 3 + Vite + TypeScript 前端（唯一运行单元）
│   ├── src/views/WorkbenchView.vue|tsx  全部模块共享工作台
│   ├── src/domain/           每个模块独立数据计算与状态逻辑
│   ├── src/api/local-service.ts   本地数据服务：列表、筛选、动作流转、导出
│   ├── src/data/             模块元数据 / 示例数据 / localStorage 持久化
│   └── vite.config.ts        dev server 配置（open: false，无 /api 代理）
├── .gitignore
└── docker-compose.yml
```

## 启动

```bash
cd frontend
npm ci
npm run dev
```

前端默认监听 `http://127.0.0.1:5173/`，dev server 不会自动打开浏览器，需要自己访问。

生产构建：

```bash
cd frontend
npm run build
```

## 业务模块

| 模块 | 目录 | 业务对象 | 主要字段 |
| --- | --- | --- | --- |
| 剖析剖面 | `profile` | 剖析剖面 | 剖面名称、采集时刻、页面URL |
| 资源捆包 | `bundle` | 资源捆包 | 捆包名称、文件数量、总体积 |
| 拆包分片 | `chunk` | 拆包分片 | 分片编号、所属捆包、分片尺寸 |
| 加载时序 | `waterfall` | 加载时序 | 请求编号、资源路径、耗时毫秒 |
| 脚本开销 | `scriptcost` | 脚本开销 | 脚本路径、解析耗时、执行耗时 |
| 布局偏移 | `layout` | 布局偏移 | 偏移分数、触发元素、记录时刻 |
| 绘制事件 | `paint` | 绘制事件 | 事件类型、涉及元素、发生时刻 |
| 缓存策略 | `cache` | 缓存策略 | 资源路径、缓存命中、过期策略 |
| 预加载项 | `prefetch` | 预加载项 | 目标路径、预载策略、触发时机 |
| 字体加载 | `font` | 字体加载 | 字体名称、文件格式、加载耗时 |
| 图片加载 | `image` | 图片加载 | 图片路径、原始尺寸、压缩比 |
| 三方脚本 | `thirdparty` | 三方脚本 | 脚本来源、注入方式、加载后果 |
| DOM节点 | `dom` | DOM节点 | 节点标签、子节点数、渲染时刻 |
| 懒加载项 | `lazy` | 懒加载项 | 组件路径、可见阈值、触发滚动 |
| 摇树结果 | `tree` | 摇树结果 | 入口模块、移除导出、回收体积 |
| 性能报告 | `report` | 性能报告 | 报告标题、覆盖版本、生成时刻 |
| 性能基线 | `baseline` | 性能基线 | 基线版本、测量指标、基线数值 |
| 对比分析 | `compare` | 对比分析 | 基准剖面、目标剖面、差异比率 |

## 约定

- 所有模块共享 `frontend/src/views/WorkbenchView.vue|tsx`，读写统一走
  `frontend/src/api/local-service.ts`。
- 字段、状态、动作与流转目标集中在 `frontend/src/data/modules.ts`；示例数据在
  `frontend/src/data/seed.ts`。
- 状态流转由 `local-service.ts` 统一落盘，模块级字段校验和动作规则在
  `frontend/src/domain/<模块>.ts`，共享页面不写业务判断。
- 想回到初始数据：清掉浏览器里 `perf-profile-desk:entries` 这一项，或调用 `resetModule(模块)`。

## 确认剖面与性能基线复测

- 确认剖面走 `src/domain/confirmation.ts` 的快速路径，只读写剖面与基线两个模块，
  不扫描加载时序等大表；工作台把跨模块分析、聚合、异常检测等重活让到空闲帧，
  大量采样存在时确认后的首帧不再被阻塞。
- 剖面状态与基线联动分两次落盘：剖面先写，写失败整笔退回、无部分提交；
  剖面写成功而基线写失败（如 `localStorage` 配额不足、另一笔大体量观测并发写入）时，
  确认所用的原观察快照会存进独立存储键 `perf-profile-desk:pending-confirmations`，
  与大体量业务数据隔离。
- 复测入口在「性能基线」模块的「剖面确认复测清单」：复测者可凭该份实际浏览器观察
  重跑补写（同版本基线幂等，只合并自己这一笔，不覆盖另一笔观测、当前大样本或
  旧/新确认的同路径数据），或明确退回后用原观察重新提交。
- 复测前会校验原观察字段（剖面名称、采集时刻、页面URL、登记编号、生效版本、负责人）
  与确认时快照是否一致；原观察已被覆盖时拒绝补写并强制退回，真实测量不会被改写。

## 本地验证

```bash
cd frontend
# 端到端场景：正常确认、配额失败留凭据、并发大写入合并、原观察失配退回等 10 个场景
node_modules/.bin/esbuild verify/confirmation.verify.ts --bundle --platform=node \
  --format=esm --alias:@=./src --outfile=verify/run-verify.mjs && node verify/run-verify.mjs
# 确认后首帧工作量对照（2500 条加载时序）
node_modules/.bin/esbuild verify/perf.bench.ts --bundle --platform=node \
  --format=esm --alias:@=./src --outfile=verify/run-bench.mjs && node verify/run-bench.mjs
```
