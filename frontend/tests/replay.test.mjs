import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createElement, useRef, useState } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

const vite = await createServer({ server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom' })
after(() => vite.close())
const load = path => vite.ssrLoadModule('/src/' + path)
const render = (component, props) => renderToStaticMarkup(createElement(component, props))
const { useScholarRuntime, executionReducer } = await load('app/hooks/useScholarRuntime.ts')
const { buildGraphLayout } = await load('features/plan-graph/buildGraphLayout.tsx')

function capture(id) {
  const item = JSON.parse(readFileSync('../backend/internal/demo/fixtures/' + id + '.json', 'utf8'))
  const { nodes } = buildGraphLayout(item.plan)
  return { ...item, nodes, task: step => item.plan.nodes[step - 1].id }
}

// Drive the real hook through successive React renders, retaining canceled callbacks
// to reproduce timer races even when the browser reuses the same timer ID.
function drive(item, steps) {
  const original = globalThis.window
  const ticks = [], finished = []
  try {
    globalThis.window = { setTimeout(fn, ms) { ticks.push({ fn, ms }); return 1 }, clearTimeout() {} }
    function Capture() {
      const [nodes, setNodes] = useState(item.nodes.map(n => ({ ...n, measured: { width: 216 } })))
      const api = useScholarRuntime({ readOnly: true, nodes, setNodes })
      const cursor = useRef(0)
      if (!cursor.current++) api.replay(nodes, item.events, item.default_selected_task_id, id => finished.push(id))
      else steps[cursor.current - 2]?.({ ...api, ...api.executionState, nodes, ticks, finished })
      return null
    }
    render(Capture)
    assert.equal(finished.length, 1)
  } finally { globalThis.window = original }
}

test('only replay owns a session, active local restore resumes SSE without selecting a task', async () => {
  const { httpClient } = await load('services/api/httpClient.ts')
  const { plan, nodes } = capture('debug')
  const tasks = nodes.map(n => n.data.task)
  for (const active of [true, false]) {
    const state = executionReducer({ replay: { index: 12 } },
      { type: 'hydrate', tasks, approved: true, replaying: active, selectedId: active ? undefined : tasks[0].ID })
    assert.deepEqual(Object.keys(state).sort(), ['approvalResolved','displayMode','isExecuting','nodeStates','selectedTask'])
    assert.equal(state.isExecuting, active)
    assert.equal(state.selectedTask, active ? null : tasks[0])
  }
  const adapter = httpClient.defaults.adapter, original = globalThis.fetch
  const requests = []
  let runtime, signal
  try {
    httpClient.defaults.adapter = async ({ url, method }) => {
      requests.push(method)
      return { status: 200, data: url.endsWith('/events') ? { events: [] } : { plan_graph: { ...plan, status: 'in_progress' } } }
    }
    globalThis.fetch = (url, init) => {
      signal = init.signal
      requests.push(url.split('/').at(-1))
      return new Promise(() => {})
    }
    function Capture() {
      runtime = useScholarRuntime({ readOnly: false, identity: {}, nodes, setNodes() {}, appendChatMessage() {} })
      return null
    }
    render(Capture)
    runtime.restore(plan.id)
    await new Promise(resolve => setImmediate(resolve))
    runtime.seekReplay(10)
    runtime.pauseReplay()
    runtime.stopReplay()
    assert.deepEqual(requests, ['get', 'get', 'stream?after=0'])
    assert.equal(signal.aborted, false)
    runtime.resetRuntimeState()
    assert.equal(signal.aborted, true)
  } finally { httpClient.defaults.adapter = adapter; globalThis.fetch = original }
})

test('parallel starts stay quiet, highlights win, and manual selection, tabs and close release follow', async () => {
  const { replaySnapshotAt } = await load('contracts/replay.ts')
  const item = capture('attention')
  const focus = i => replaySnapshotAt(item.nodes, item.events, i).focusId
  for (const i of [11,12,15,16,17,20]) assert.equal(focus(i), item.task(2))
  for (const i of [21,23]) assert.equal(focus(i), item.task(4))
  for (const [id, index] of [['debug',46], ['benchmark',38], ['attention',23]]) {
    const { nodes, events } = capture(id)
    const [first, other] = [events[1], events[index]]
    assert.equal(replaySnapshotAt(nodes, [first,other], 1).focusId, other.task_id)
  }
  drive(item, [
    r => { assert.ok(r.selectedTask); r.seekReplay(23) },
    r => { assert.equal(r.displayMode, 'report'); r.onNodeClick(null, r.nodes.find(n => n.id === item.task(2))) },
    r => { assert.equal(r.replay.follow, false); r.seekReplay(66) },
    r => { assert.equal(r.selectedTask.ID, item.task(2)); r.setReplayFollow(true) },
    r => { assert.equal(r.selectedTask.ID, item.task(9)); r.setDisplayMode('logs') },
    r => { assert.equal(r.replay.follow, false); r.setReplayFollow(true) },
    r => { assert.equal(r.displayMode, 'report'); r.closeTaskPanel() },
    r => { assert.equal(r.replay.follow, false); r.seekReplay(78) },
    r => { assert.equal(r.selectedTask, null); r.setReplayFollow(true) },
    r => { assert.equal(r.displayMode, 'evidence'); r.setDisplayMode('logs'); r.seekReplay(79) },
    r => { assert.equal(r.displayMode, 'logs'); assert.ok(r.replay.paused); r.stopReplay() },
    r => assert.deepEqual(r.finished, [item.default_selected_task_id]),
  ])
  drive(item, [
    r => { r.onNodeClick(null, r.nodes.find(n => n.id === item.task(3))); r.seekReplay(79) },
    r => {
      r.ticks[0].fn()
      assert.equal(r.selectedTask.ID, item.task(3))
      assert.ok(r.replay.paused)
      r.stopReplay()
      assert.deepEqual(r.finished, [item.default_selected_task_id])
    },
  ])
  const benchmark = capture('benchmark')
  drive(benchmark, [
    r => { assert.equal(r.selectedTask.ID, benchmark.task(1)); r.seekReplay(2) },
    r => { assert.equal(r.selectedTask.ID, benchmark.task(1)); r.stopReplay() },
    r => assert.deepEqual(r.finished, [benchmark.task(10)]),
  ])
})

test('forward and backward seeks project only arrived logs, artifacts and retries and cancel old ticks', async () => {
  const { replaySnapshotAt } = await load('contracts/replay.ts')
  for (const [id, start, end] of [['debug',46,50], ['benchmark',37,38]]) {
    const item = capture(id)
    const key = item.task(8)
    const before = replaySnapshotAt(item.nodes, item.events, start)
    const after = replaySnapshotAt(item.nodes, item.events, end)
    assert.doesNotMatch(before.nodeStates[key].logs, /applied 1 bounded|调度自动重试|value_preview/)
    assert.equal(before.nodeStates[key].result, '')
    assert.equal(before.artifacts.paper_patch_manifest, undefined)
    assert.equal(before.retries[key]?.length ?? 0, 0)
    if (id === 'debug') {
      assert.match(before.nodeStates[key].logs, /KeyError/)
      assert.match(after.artifacts.paper_patch_manifest, /TEMPERATURE_GRID_KEY/)
      assert.match(after.nodeStates[key].logs, /applied 1 bounded/)
    } else assert.match(after.retries[key][0], /repository files changed/)
    let stale
    drive(item, [
      r => { stale = r.ticks[0].fn; r.seekReplay(start) },
      r => { stale(); assert.equal(r.ticks.length, 2); assert.deepEqual(r.nodeStates, before.nodeStates); r.seekReplay(end) },
      r => { assert.deepEqual(r.nodeStates, after.nodeStates); r.pauseReplay(); r.seekReplay(start) },
      r => {
        assert.ok(r.replay.paused)
        assert.deepEqual(r.nodeStates, before.nodeStates)
        assert.deepEqual(r.replay.artifacts, before.artifacts)
        assert.deepEqual(r.replay.retries, before.retries)
        assert.ok(r.nodes.every(n => n.measured.width === 216 && n.data.status === before.statuses[n.id]))
        r.ticks.at(-1).fn()
        assert.equal(r.ticks.length, 3)
        r.setReplaySpeed(0.5)
        r.resumeReplay()
      },
      r => { assert.ok(r.ticks.at(-1).ms >= 40); r.ticks.at(-1).fn() },
      r => { assert.deepEqual(r.nodeStates, replaySnapshotAt(item.nodes, item.events, start + 1).nodeStates)
        r.seekReplay(item.events.length - 2) },
      r => { const last = r.ticks.at(-1).fn; last(); last(); r.seekReplay(item.events.length - 1) },
      r => assert.deepEqual(r.finished, [item.task(11)]),
    ])
  }
})

test('the three clocks preserve array order, dwell on results and land on real chapter events', async () => {
  const { replaySteps } = await load('contracts/workspace.ts')
  const { extractReplayMilestones } = await load('contracts/replay.ts')
  for (const [id, labels, indexes, cards] of [
    ['attention', ['冻结标准','ToT 5选2剪枝','CPU 消融运行','门禁判缺资产'], [18,23,66,78], [23,66,78]],
    ['debug', ['冻结8项标准','捕获 KeyError','自动补丁重跑','门禁裁决'], [34,46,50,67], [50,67]],
    ['benchmark', ['数据画像与找仓','生成适配器','调度自动重试','Go 独立重算'], [4,16,38,56], [44,56]],
  ]) {
    const { plan, events } = capture(id)
    const original = structuredClone(events)
    const steps = replaySteps(events)
    const sum = steps.reduce((a,b) => a + b, 0)
    assert.ok(sum >= 10500 && sum <= 15500, id + ' ' + sum)
    for (const i of cards) assert.ok(steps[i] >= 700 && steps[i] <= 1100)
    if (id === 'attention') assert.ok(steps[44] < steps[21])
    const chapters = extractReplayMilestones(plan, events)
    assert.deepEqual(chapters.map(c => c.label), labels)
    assert.deepEqual(chapters.map(c => c.index), indexes)
    assert.deepEqual(events, original)
  }
})

async function sidebarAt(item, index, step, displayMode, patch = {}) {
  const { replaySnapshotAt } = await load('contracts/replay.ts')
  const { ExecutionSidebar } = await load('features/execution/ExecutionSidebar.tsx')
  const frame = replaySnapshotAt(item.nodes, item.events, index)
  const id = item.task(step)
  const state = frame.nodeStates[id]
  const selectedTask = item.nodes.find(n => n.id === id).data.task
  const plan = { ...item.plan, get artifacts() { throw Error('read terminal artifacts') } }
  return render(ExecutionSidebar, {
    selectedTask, recordedCase: { ...item, plan }, reviewNote: 'future note', readOnly: true,
    displayMode, isExecuting: true, replay: { ...frame, index, follow: true },
    executionLogs: state.logs, executionResult: state.result, executionStructuredData: state.structuredData,
    executionCode: state.code, ...patch,
  })
}

test('paper execution distinguishes a patch from single-run CPU results and falls back to arrived report text', async () => {
  const item = capture('debug')
  const html = await sidebarAt(item, 50, 8, 'report', { executionResult: 'raw report' })
  for (const part of ['2 次运行','退出码 1','退出码 0','KeyError','235063c3','208cba48',
    '+    temperatures = config[TEMPERATURE_GRID_KEY]', '展开报告原文']) assert.ok(html.includes(part), part)
  assert.doesNotMatch(html, /raw report|future note|查看 8 项主张裁决/)
  for (const value_preview of [undefined, '[{"repair":1', '[{"diff":"partial","diff_truncated":true}]']) {
    const broken = structuredClone(item.events)
    broken[49].payload.artifacts = [{ key: 'paper_patch_manifest', value_preview }]
    const fallback = await sidebarAt({ ...item, events: broken }, 50, 8, 'report')
    assert.match(fallback, /\+    temperatures = config\[TEMPERATURE_GRID_KEY\]/)
    assert.doesNotMatch(fallback, /partial/)
  }
  const cpu = await sidebarAt(capture('attention'), 66, 9, 'report')
  for (const part of ['1 次运行', '基线 + 4 变体', '0.172271','no_scaling','no_residual','sequence_8','sequence_32'])
    assert.ok(cpu.includes(part), part)
  assert.doesNotMatch(cpu, /补丁|KeyError|future note/)
})

test('sidebar and graph expose only reached results, including reversible retries and the final evidence gate', async () => {
  const { GraphPanel } = await load('features/plan-graph/GraphPanel.tsx')
  const attention = capture('attention'), debug = capture('debug'), benchmark = capture('benchmark')
  const graph = render(GraphPanel, { nodes: [], edges: [], readOnly: true, isExecuting: true, replaying: true, recordedCase: attention })
  assert.doesNotMatch(graph, /录制终态|缺资产|CPU 消融/)
  assert.match(graph, /运行中 0/)
  const ablation = await sidebarAt(attention, 23, 4, 'report')
  assert.match(ablation, /5 选 2 · 计划估算/)
  assert.match(ablation, /剪枝/)
  assert.doesNotMatch(ablation, /future note|基线 \+ 4|no_residual|run_metrics|## ToT/)
  assert.doesNotMatch(await sidebarAt(attention, 23, 9, 'logs'), /no_scaling|run_metrics|0\.172271/)
  assert.doesNotMatch(await sidebarAt(debug, 46, 8, 'logs'), /TEMPERATURE_GRID_KEY|208cba48|paper_patch_manifest/)
  for (const index of [37,38,37,44]) {
    const html = await sidebarAt(benchmark, index, 8, 'logs')
    assert.ok(html.includes((index >= 38 ? 1 : 0) + ' 次调度自动重试'))
    assert.equal(html.includes('repository files changed'), index >= 38)
    assert.equal(html.includes('0 次适配器修复'), index === 44)
  }
  const scores = await sidebarAt(benchmark, 56, 10, 'report')
  assert.match(scores, /原始标签/)
  assert.match(scores, /macro_f1/)
  assert.match(scores, /0\.8667/)
  const graphView = await sidebarAt(debug, 67, 11, 'evidence')
  assert.match(graphView, /主张验证通过率/)
  assert.doesNotMatch(graphView, /future note|复核补注/)
})

test('only expanded, reached reports show human corrections without future gate results', async () => {
  const item = capture('debug')
  for (const [i,step] of [[46,1],[66,9]]) {
    const html = await sidebarAt(item,i,step,'report-expanded')
    assert.match(html, /模型生成原文.*人工复核注记.*CIFAR-10.*ResNet-110.*15-bin/)
    assert.doesNotMatch(html, /future note|2\/8 项通过|均已被门禁判为|录制初版注记/)
    assert.doesNotMatch(await sidebarAt(item,i,step,'report'), /人工复核注记/)
    assert.doesNotMatch(await sidebarAt(item,0,step,'report-expanded'), /人工复核注记/)
  }
  assert.doesNotMatch(await sidebarAt(item,66,11,'report-expanded'), /人工复核注记/)
  assert.match(await sidebarAt(item,67,11,'report-expanded'), /人工复核注记.*仅获数值支持/)
  const attention = await sidebarAt(capture('attention'),23,1,'report-expanded')
  assert.match(attention,/head_dim=16/)
  assert.doesNotMatch(attention,/21\.43%|future note/)
  assert.match(await sidebarAt(capture('benchmark'),62,11,'report-expanded'),/哈希.*日期/)
})

test('manual stop restores the original selection and a paused end can be rewound', () => {
  const b = capture('benchmark')
  drive(b, [
    r => r.stopReplay(),
    r => assert.deepEqual(r.finished, [b.task(10)]),
  ])
  drive(b, [
    r => { r.pauseReplay(); r.seekReplay(b.events.length - 1) },
    r => { assert.equal(r.finished.length,0); assert.ok(r.replay.paused); r.seekReplay(37) },
    r => { assert.equal(r.replay.index,37); r.stopReplay() },
    r => assert.deepEqual(r.finished,[b.task(10)]),
  ])
})

test('last tick keeps the expanded report on manual takeover, follow ends at step 11', () => {
  const d = capture('debug')
  drive(d, [
    r => r.seekReplay(50),
    r => { r.setDisplayMode('report-expanded'); r.seekReplay(d.events.length-2) },
    r => r.ticks.at(-1).fn(),
    r => {
      assert.equal(r.finished.length,0)
      assert.equal(r.displayMode,'report-expanded')
      assert.equal(r.selectedTask.ID,d.task(8))
      assert.ok(r.replay.paused)
      r.stopReplay()
    },
  ])
  for (const id of ['debug','attention','benchmark']) {
    const item = capture(id)
    drive(item, [
      r => r.seekReplay(item.events.length-2),
      r => r.ticks.at(-1).fn(),
      r => assert.deepEqual(r.finished,[item.task(11)]),
    ])
  }
})
