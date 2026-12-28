import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { createElement, useRef } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

// Vite compiles the same TSX used in the app. No HTTP listener or model is involved.
const vite = await createServer({ server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom' })
after(() => vite.close())
const load = path => vite.ssrLoadModule('/src/' + path)
const render = (Component, props) => renderToStaticMarkup(createElement(Component, props))

test('nil Go slices do not crash the layout', async () => {
  const { buildGraphLayout } = await load('features/plan-graph/buildGraphLayout.tsx')
  const { nodes, edges } = buildGraphLayout({
    nodes: [{ id: 'root', name: 'root', dependencies: null }], edges: null,
  })
  assert.deepEqual(nodes[0].data.task.Dependencies, [])
  assert.deepEqual(edges, [])
})

test('restrict controls on both the graph and node detail while preserving local actions', async () => {
  const { GraphPanel } = await load('features/plan-graph/GraphPanel.tsx')
  const { ExecutionSidebar } = await load('features/execution/ExecutionSidebar.tsx')
  const base = { nodes: [], edges: [], runAllText: '运行计划', requiresApproval: true }
  assert.match(render(GraphPanel, base), /审批并运行/)
  assert.match(render(GraphPanel, { ...base, readOnly: true }), /审批计划/)
  for (const status of ['failed', 'pending']) {
    const graph = render(GraphPanel, {
      ...base, readOnly: true, requiresApproval: false, nodes: [{ id: 'x', position: { x: 0, y: 0 }, data: { status } }],
    })
    assert.doesNotMatch(graph, /重试失败节点|运行计划/)
  }
  const sidebar = { selectedTask: { Name: 'Index' }, displayMode: 'logs' }
  assert.match(render(ExecutionSidebar, sidebar), /启动 Agent/)
  assert.doesNotMatch(render(ExecutionSidebar, { ...sidebar, readOnly: true }), /启动 Agent/)
})

test('public chat ignores stale actions and only offers a validated arXiv link', async () => {
  const { ChatMessageList } = await load('features/chat/ChatMessageList.tsx')
  const history = { role: 'system', text: '{"score":0.71}', actions: ['open_pdf','translate_full','close_pdf'] }
  const props = { readOnly: true, chatHistory: [{ ...history, arxivId: '1706.03762v2' }] }
  const chat = render(ChatMessageList, props)
  assert.doesNotMatch(chat, /翻译|游客模式|关闭阅读器/)
  assert.match(chat, /href="https:\/\/arxiv.org\/abs\/1706.03762v2"/)
  assert.match(chat, /language-json/)
  assert.doesNotMatch(render(ChatMessageList, { ...props, chatHistory: [{ ...history, arxivId: '../bad' }] }), /href=/)
})

test('routing, error messages and three-times replay clock', async () => {
  const { isTaskIntent, requestMessage, replayDelay } = await load('contracts/workspace.ts')
  for (const word of ['复现', '消融', 'arXiv', '完整训练', 'REPLICATE', '哪个好', 'dspy', 'Llama_Index', 'vs', 'benchmark', 'NumPy', '计算', '绘图']) {
    assert.equal(isTaskIntent(word), true, word)
  }
  for (const word of ['你好', '解释梯度', 'summary', 'hi']) assert.equal(isTaskIntent(word), false, word)
  for (const [status, pattern] of [[401, /体验码/], [403, /权限|只读/], [429, /频繁|额度/], [503, /模型/]]) {
    assert.match(requestMessage({response: {status}}, 'fallback'), pattern)
  }
  assert.equal(replayDelay('2026-05-01T00:00:00Z', '2026-05-01T00:00:09Z'), 450)
  assert.equal(replayDelay('2026-05-01T00:00:00Z', '2026-05-01T00:00:00.900Z'), 300)
  assert.ok(replayDelay('bad', 'bad') >= 80)
  assert.ok(replayDelay('2026-05-01', '2026-05-01') >= 80)
})
test('public approval records only, session reset disposes local SSE', async () => {
  const { useScholarRuntime } = await load('app/hooks/useScholarRuntime.ts')
  const { httpClient } = await load('services/api/httpClient.ts')
  const paths = []
  let runtime
  let closed = 0
  const adapter = httpClient.defaults.adapter
  const source = globalThis.fetch
  try {
    httpClient.defaults.adapter = async config => {
      paths.push(config.url)
      return { status: 200, data: {} }
    }
    globalThis.fetch = async (_, {signal}) => {
      signal.addEventListener('abort', () => closed++)
      return new Response('')
    }
    function Capture({ readOnly }) {
      runtime = useScholarRuntime({ nodes: [], readOnly, identity: {}, setNodes() {}, appendChatMessage() {}, onApproved() {} })
      return null
    }
    render(Capture, { readOnly: true })
    await runtime.handleApproveAndRun('public')
    await runtime.handleRunAllTasks('public')
    assert.deepEqual(paths, ['/api/plans/public/approve'])
    render(Capture, { readOnly: false })
    await runtime.handleApproveAndRun('local')
    runtime.resetRuntimeState()
    assert.deepEqual(paths.slice(1), ['/api/plans/local/approve', '/api/plans/local/execute'])
    assert.equal(closed, 1)
  } finally {
    globalThis.fetch = source
    httpClient.defaults.adapter = adapter
  }
})

test('public workspace does not read browser sessions and displays no login or upload tools', async () => {
  const { DemoChat } = await load('app/components/DemoChat.tsx')
  const { useScholarChatFlow } = await load('app/hooks/useScholarChatFlow.ts')
  const original = globalThis.window
  let reads = 0
  try {
    globalThis.window = { get localStorage() { reads++; throw Error('unexpected access') } }
    function Capture() {
      const chat = useScholarChatFlow({ readOnly: true })
      return createElement(DemoChat, { chat, demo: { live_llm_enabled: false } })
    }
    const html = render(Capture)
    assert.equal(reads, 0)
    assert.doesNotMatch(html, /登录|添加附件|type="file"|全文翻译/)
    assert.match(html, /ToT/)
  } finally {
    globalThis.window = original
  }
})

test('rate limits, capacity limits and missing configuration have distinct messages', async () => {
  const { requestMessage } = await load('contracts/workspace.ts')
  const message = (status, code) => requestMessage({response: {status, data: {code}}}, '')
  assert.notEqual(message(429, 'DEMO_RATE_LIMIT'), message(429, 'DEMO_QUOTA'))
  assert.notEqual(message(503, 'DEMO_MODEL_ERROR'), message(503, 'DEMO_NO_MODEL'))
})

test('public markdown does not automatically load remote images', async () => {
  const { ChatMessageList } = await load('features/chat/ChatMessageList.tsx')
  const html = render(ChatMessageList, {
    readOnly: true, chatHistory: [{ role: 'system', text: '![image](https://example.invalid/test)' }],
  })
  assert.doesNotMatch(html, /<img /)
})

test('pending cases offer no replay, and product view separates historical results from planned evaluations', async () => {
  const { DemoDialog, DemoTopBar } = await load('app/components/DemoTopBar.tsx')
  const demo = { cases: [{ id: 'attention', title: 'Attention', capture_status: 'pending_capture' }], eval_summary: {
    intent: { date: '2026-10-22', samples: 80, classes: 4, parse_failures: 2, rule_accuracy: 0.875, llm_accuracy: 0.975, auto_accuracy: 1 },
    repo_discovery: { rounds: 3, notes: [] },
    claim_evidence: { count: 30, status: 'pending_live_run' },
    research_coding: { count: 16, status: 'pending_live_run' },
  } }
  const bar = render(DemoTopBar, { demo, selected: demo.cases[0] })
  assert.match(bar, /待录制/)
  assert.match(bar, /公网只读 Demo/)
  assert.match(bar, /disabled="" title="真实轨迹录制后可回放"/)
  const drawer = render(DemoDialog, { kind: 'eval', demo })
  assert.match(drawer, /2026-10-22/)
  assert.match(drawer, /97.5%/)
  assert.equal(drawer.match(/待实跑/g)?.length, 2)
})

test('switching cases atomically replaces results, approval, selected task and execution state', async () => {
  const { executionReducer } = await load('app/hooks/useScholarRuntime.ts')
  const { graphTaskToTask } = await load('features/plan-graph/buildGraphLayout.tsx')
  const prior = {
    selectedTask: { ID: 'same' }, isExecuting: true, approvalResolved: true,
    displayMode: 'plot', nodeStates: { stale: { logs: 'previous' }, same: { code: 'previous' } },
  }
  const task = graphTaskToTask({id: 'same', dependencies: null, result: 'next', structured_data: '{}', image_base_64: 'b64'})
  const next = executionReducer(prior, {type: 'hydrate', tasks: [task], approved: false, replaying: false})
  assert.deepEqual(next, {
    selectedTask: null, isExecuting: false, approvalResolved: false, displayMode: 'logs',
    nodeStates: { same: { code: '', logs: '', result: 'next', structuredData: '{}', imageBase64: 'b64' } },
  })
})

test('switching sessions before the local execute request resolves never creates a stale stream', async () => {
  const { useScholarRuntime } = await load('app/hooks/useScholarRuntime.ts')
  const { httpClient } = await load('services/api/httpClient.ts')
  let runtime
  let opened = 0
  const adapter = httpClient.defaults.adapter
  const source = globalThis.fetch
  try {
    httpClient.defaults.adapter = async () => ({ status: 200, data: {} })
    globalThis.fetch = async () => {
      opened++
      return new Response('')
    }
    function Capture() {
      runtime = useScholarRuntime({ nodes: [], readOnly: false, identity: {}, setNodes() {}, appendChatMessage() {} })
      return null
    }
    render(Capture)
    const pending = runtime.handleRunAllTasks('local')
    runtime.resetRuntimeState()
    await pending
    assert.equal(opened, 0)
  } finally {
    globalThis.fetch = source
    httpClient.defaults.adapter = adapter
  }
})

test('mobile ten-node DAG fits without blank parallel lanes', async () => {
  const { buildGraphLayout } = await load('features/plan-graph/buildGraphLayout.tsx')
  const prev = globalThis.window
  try {
    globalThis.window = { innerWidth: 390 }
    const tasks = Array.from({ length: 9 }, (_, i) => ({
      id: String(i), name: 'step', dependencies: i ? [String(i-1)] : null,
    }))
    tasks.push({ id: 'rubric', name: 'rubric', dependencies: ['0'] })
    const { nodes } = buildGraphLayout({ nodes: tasks, edges: [] })
    const height = Math.max(...nodes.map(n => n.position.y + n.style.minHeight)) - 48
    assert.ok(height * 0.5 * 1.16 < 524, 'initial fit clips the first or last level')
  } finally {
    globalThis.window = prev
  }
})

test('mobile ToT DAG wraps three parallel branches into two columns', async () => {
  const { buildGraphLayout } = await load('features/plan-graph/buildGraphLayout.tsx')
  const prev = globalThis.window
  try {
    globalThis.window = { innerWidth: 390, innerHeight: 844 }
    const tasks = Array.from({ length: 9 }, (_, i) => ({
      id: String(i), name: 'step', dependencies: i ? [String(i - 1)] : null,
    }))
    tasks.push({ id: 'rubric', name: 'rubric', dependencies: ['0'] },
      { id: 'tot', name: 'ablation', dependencies: ['0'] })
    tasks[2].dependencies.push('tot')
    tasks[6].dependencies.push('rubric')
    const { nodes } = buildGraphLayout({ nodes: tasks, edges: [] })
    assert.equal(nodes.length, 11)
    assert.equal(new Set(nodes.map(n => n.position.x)).size, 2)
    assert.equal(new Set(nodes.map(n => n.position.x + ',' + n.position.y)).size, 11)
    const height = Math.max(...nodes.map(n => n.position.y + n.style.minHeight)) - 48
    assert.ok(height * 0.48 * 1.16 < 544)
  } finally {
    globalThis.window = prev
  }
})

test('English reproduction goes to planning', async () => {
  const { isTaskIntent } = await load('contracts/workspace.ts')
  assert.equal(isTaskIntent('Run a full reproduction of Attention Is All You Need'), true)
})

test('only plans requiring approval explain how the decision is recorded', async () => {
  const { publicPlanMessage } = await load('contracts/workspace.ts')
  assert.doesNotMatch(publicPlanMessage({ approval: { required: false } }), /审批/)
  assert.doesNotMatch(publicPlanMessage({}), /审批/)
  assert.match(publicPlanMessage({ approval: { required: true } }), /审批只记录你的选择/)
})

test('verified evaluations show scope and public cost caveats', async () => {
  const { DemoDialog } = await load('app/components/DemoTopBar.tsx')
  const { readFileSync } = await import('node:fs')
  const eval_summary = JSON.parse(readFileSync('../backend/internal/demo/eval_summary.json', 'utf8'))
  const html = render(DemoDialog, { demo: { eval_summary }, kind: 'eval' })
  for (const fact of ['46 题合成评测集', '12ffa1c4', '公开原价参考估算，非实际账单', '2/10', '0/12', '1/26', '5/5', '0.9492', '1.0000', '有效完成 11 题', '无损回滚 2 题',
    '符合预期拒答 3 题', '画像层前置拦截', '分母为 11', '历史独立分类器评测，当前规划入口已调整']) {
    assert.ok(html.includes(fact), fact)
  }
  assert.doesNotMatch(html, /待实跑/)
  assert.equal(eval_summary.intent.date, '2026-10-22')
  assert.ok(html.indexOf('46 题') < html.indexOf('80 条'))
})

test('real captures open the recorded node and replay within the presentation budget', async () => {
  const { readFileSync } = await import('node:fs')
  const { replaySteps } = await load('contracts/workspace.ts')
  const { graphTaskToTask } = await load('features/plan-graph/buildGraphLayout.tsx')
  const { executionReducer } = await load('app/hooks/useScholarRuntime.ts')
  const { CaseDetail } = await load('app/components/CaseBrowser.tsx')
  for (const id of ['attention', 'debug', 'benchmark']) {
    const selected = JSON.parse(readFileSync('../backend/internal/demo/fixtures/' + id + '.json', 'utf8'))
    const tasks = selected.plan.nodes.map(graphTaskToTask)
    const state = executionReducer(undefined, { type: 'hydrate', tasks, selectedId: selected.default_selected_task_id })
    assert.equal(state.selectedTask.ID, selected.default_selected_task_id)
    if (id === 'attention') assert.equal(state.displayMode, 'evidence')
    const stamps = selected.events.map(e => e.timestamp)
    const steps = replaySteps(selected.events)
    assert.equal(steps.length, stamps.length - 1)
    assert.deepEqual(selected.events.map(e => e.timestamp), stamps)
    const total = steps.reduce((sum, ms) => sum + ms, 0)
    assert.ok(total >= 10000 && total <= 18000, id + ' replay ms ' + total)
    const html = render(CaseDetail, { selected, cases: [selected] })
    assert.ok(html.includes(selected.repo_url + '/commit/' + selected.commit_sha))
    assert.match(html, /target="_blank" rel="noopener noreferrer"/)
  }
})

test('stopping a replay invalidates even an already queued callback', async () => {
  const { readFileSync } = await import('node:fs')
  const { events } = JSON.parse(readFileSync('../backend/internal/demo/fixtures/attention.json', 'utf8'))
  const { useScholarRuntime } = await load('app/hooks/useScholarRuntime.ts')
  const original = globalThis.window
  let runtime, queued, cleared
  let timers = 0
  try {
    globalThis.window = {
      setTimeout(callback) { queued = callback; return ++timers },
      clearTimeout(id) { cleared = id },
    }
    function Capture() {
      runtime = useScholarRuntime({ readOnly: true, nodes: [], setNodes() {} })
      return null
    }
    render(Capture)
    runtime.replay([], events)
    runtime.hydrate([], false)
    assert.equal(cleared, 1)
    queued()
    assert.equal(timers, 1)
  } finally {
    globalThis.window = original
  }
})

test('benchmark shows both independent scores even when the adapter reports only accuracy', async () => {
  const { readFileSync } = await import('node:fs')
  const { ExecutionSidebar } = await load('features/execution/ExecutionSidebar.tsx')
  const { graphTaskToTask } = await load('features/plan-graph/buildGraphLayout.tsx')
  const { plan } = JSON.parse(readFileSync('../backend/internal/demo/fixtures/benchmark.json', 'utf8'))
  const task = graphTaskToTask(plan.nodes.find(n => n.type === 'benchmark_validate'))
  const html = render(ExecutionSidebar, { selectedTask: task, readOnly: true, displayMode: 'report',
    executionResult: task.Result, executionStructuredData: task.StructuredData })
  assert.match(html, /macro_f1/)
  assert.match(html, /0\.8667/)
})

test('compact evidence has a readable result without zooming the canvas', async () => {
  const { readFileSync } = await import('node:fs')
  const { ClaimEvidenceGraphView } = await load('features/claim-evidence/ClaimEvidenceGraphView.tsx')
  const { plan } = JSON.parse(readFileSync('../backend/internal/demo/fixtures/attention.json', 'utf8'))
  const rawGraph = plan.artifacts.claim_evidence_graph.value
  const html = render(ClaimEvidenceGraphView, { rawGraph, compact: true })
  assert.ok(html.includes(JSON.parse(rawGraph).claims[0].criteria[0].observed_value))
})

const banner = '模型生成原文（未经逐句事实核验）· 结论与数值请以运行工件、Go 独立重算及证据图为准'
const reasonLabel = '模型裁决说明（未经逐句核验）'

async function renderSnapshot(id, type, displayMode, readOnly = true) {
  const { readFileSync } = await import('node:fs')
  const { ExecutionSidebar } = await load('features/execution/ExecutionSidebar.tsx')
  const { graphTaskToTask } = await load('features/plan-graph/buildGraphLayout.tsx')
  const detail = JSON.parse(readFileSync('../backend/internal/demo/fixtures/' + id + '.json', 'utf8'))
  const task = graphTaskToTask(detail.plan.nodes.find(n => n.type === type))
  return render(ExecutionSidebar, { selectedTask: task, displayMode, readOnly,
    reviewNote: detail.review_notes?.[task.Type], executionResult: task.Result,
    executionStructuredData: task.StructuredData })
}

test('both report sizes distinguish model prose and disclose case-specific errors', async () => {
  for (const mode of ['report', 'report-expanded']) {
    for (const [id, type, correction] of [
      ['debug', 'paper_compare', '节点 11 证据图'],
      ['debug', 'paper_parse', '节点 11 证据图'],
      ['benchmark', 'framework_report', '节点 10'],
      ['attention', 'paper_parse', 'head_dim=16'],
    ]) {
      const html = await renderSnapshot(id, type, mode)
      assert.ok(html.includes(banner), id + type + mode)
      assert.ok(html.indexOf(correction) > html.indexOf(banner))
    }
    for (const [id, type] of [['debug', 'paper_code_execute'], ['benchmark', 'benchmark_validate'],
      ['attention', 'ablation_design'], ['attention', 'claim_rubric_extract']]) {
      assert.ok(!(await renderSnapshot(id, type, mode)).includes(banner))
    }
    const local = await renderSnapshot('debug', 'paper_compare', mode, false)
    assert.ok(local.includes(banner) && !local.includes('节点 11 证据图'))
  }
})

test('criterion rationale and its correction are distinct from measured evidence', async () => {
  for (const mode of ['evidence', 'evidence-expanded']) {
    const html = await renderSnapshot('attention', 'claim_evidence_build', mode)
    assert.ok(html.includes(reasonLabel))
    assert.ok(html.indexOf('观测值') >= 0 && html.indexOf('观测值') < html.indexOf(reasonLabel))
    for (const fact of ['head_dim=16', 'd_k=64', '-21.43%']) assert.ok(html.includes(fact))
    assert.ok(!html.includes(banner))
  }
})

test('PDF dependencies and source imports use only the pinned local reader', async () => {
  const { globSync, readFileSync, existsSync } = await import('node:fs')
  const { default: ts } = await import('typescript')
  const read = path => readFileSync(path, 'utf8')
  const manifest = JSON.parse(read('package.json'))
  const lock = JSON.parse(read('package-lock.json'))
  const reader = 'pdfjs-dist'
  const pdfNames = names => names.filter(name => /pdf/i.test(name))
  for (const pkg of [manifest, ...Object.values(lock.packages)]) {
    for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
      for (const [name, spec] of Object.entries(pkg[field] ?? {})) {
        if (/pdf/i.test(name) || /^npm:.*pdf/i.test(spec)) {
          assert.equal(name, reader)
          assert.equal(spec, '3.11.174')
        }
      }
    }
  }
  assert.equal(manifest.dependencies[reader], '3.11.174')
  assert.equal(lock.packages[''].dependencies[reader], '3.11.174')
  assert.deepEqual(pdfNames(Object.keys(lock.packages)), ['node_modules/pdfjs-dist'])
  assert.equal(lock.packages['node_modules/pdfjs-dist'].version, '3.11.174')
  const imports = new Set()
  for (const path of globSync('src/**/*.{js,jsx,ts,tsx,css}')) {
    const source = read(path)
    const collect = name => {
      if (!name.startsWith('.') && /pdf/i.test(name)) imports.add(name)
    }
    if (path.endsWith('.css')) {
      for (const match of source.matchAll(/@import\s+(?:url\()?['"]([^'"]+)/g)) collect(match[1])
      continue
    }
    const visit = node => {
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
        if (node.moduleSpecifier) collect(node.moduleSpecifier.text)
      } else if (ts.isCallExpression(node) &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword || node.expression.text === 'require') &&
        node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) collect(node.arguments[0].text)
      ts.forEachChild(node, visit)
    }
    visit(ts.createSourceFile(path, source, ts.ScriptTarget.Latest))
  }
  assert.ok(imports.has(reader))
  assert.ok(imports.has('pdfjs-dist/build/pdf.worker.min.js?url'))
  for (const name of imports) {
    if (name === reader) continue
    assert.match(name, /^pdfjs-dist\/[\w./-]+(?:\?url)?$/)
    assert.ok(!name.includes('..') && existsSync('node_modules/' + name.split('?')[0]))
  }
})

test('PDF selection and translation prepare editable drafts without sending or simulating results', async () => {
  const { readFileSync } = await import('node:fs')
  const read = path => readFileSync('src/' + path, 'utf8')
  const flow = read('app/hooks/usePdfAssistFlow.ts')
  const panel = read('features/pdf-viewer/PdfPanel.tsx')
  assert.doesNotMatch(flow + panel, /setTimeout|mockResult|翻译已完成|handleSendMessage/)
  assert.match(panel, /window\.getSelection\(/)
  assert.match(panel, /renderTextLayer/)
  assert.match(panel, /isEvalSupported:\s*false/)
  const { usePdfAssistFlow } = await load('app/hooks/usePdfAssistFlow.ts')
  const prompts = [], logs = [], messages = []
  let pdf
  function Capture() {
    pdf = usePdfAssistFlow({
      setPrompt: value => prompts.push(value),
      appendSelectedTaskLog: line => logs.push(line),
      appendChatMessage: message => messages.push(message),
    })
    return null
  }
  render(Capture, {})
  pdf.handleAskAI('   ')
  assert.equal(prompts.length, 0)
  pdf.handleAskAI('  two independent runs  ')
  assert.deepEqual(prompts, ['请解释以下文献片段，并指出其假设与限制。\n“two independent runs”'])
  assert.match(logs[0], /划词追问/)
  assert.equal(messages.length, 1)
  assert.match(messages[0].text, /未发送/)
  pdf.handleFullTranslation()
  assert.match(prompts[1], /翻译.*总结/)
  assert.equal(messages.length, 1)
})

test('local chat and document controls have stable field names', async () => {
  const { ChatPanel } = await load('features/chat/ChatPanel.tsx')
  const panel = render(ChatPanel, {
    state: { sessions: [], chatHistory: [], loginInput: '', pendingAttachments: [], prompt: '' },
    chatActions: {}, pdfActions: {}, taskActions: {},
  })
  assert.match(panel, /name="user-id"/)
  assert.match(panel, /name="chat-prompt"/)
  assert.match(panel, /name="attachments"/)
})

test('PDF retries own a fresh worker and release the port on close', async () => {
  const { readFileSync } = await import('node:fs')
  const panel = readFileSync('src/features/pdf-viewer/PdfPanel.tsx', 'utf8')
  assert.match(panel, /new Worker\(workerUrl\)/)
  assert.match(panel, /PDFWorker\.fromPort\(\{ port \}\)/)
  assert.match(panel, /port\.onerror/)
  assert.match(panel, /port\.terminate\(\)/)
  assert.match(panel, /worker\.destroy\(\)/)
})


test('local PDF CMaps and their license ship with the same pinned worker', async () => {
  const { readFileSync, readdirSync } = await import('node:fs')
  const { build } = await import('vite')
  const panel = readFileSync('src/features/pdf-viewer/PdfPanel.tsx', 'utf8')
  assert.match(panel, /cMapUrl:\s*['"]\/cmaps\/['"]/)
  assert.match(panel, /cMapPacked:\s*true/)
  const output = await build({
    logLevel: 'error',
    build: { write: false, rollupOptions: { input: 'src/contracts/events.ts' } },
  })
  const assets = new Map(output.output.map(file => [file.fileName, file]))
  const dir = 'node_modules/pdfjs-dist/cmaps/'
  const files = readdirSync(dir).filter(file => file.endsWith('.bcmap'))
  assert.ok(files.includes('UniGB-UCS2-H.bcmap') && files.includes('GBK-EUC-H.bcmap'))
  for (const name of [...files, 'LICENSE']) {
    const url = 'cmaps/' + (name === 'LICENSE' ? 'LICENSE.txt' : name)
    assert.ok(assets.has(url), url)
    assert.deepEqual(Buffer.from(assets.get(url).source), readFileSync(dir + name))
  }
})

test('composer actions occupy a separate row below the scrollable draft', async () => {
  const { ChatComposer } = await load('features/chat/ChatComposer.tsx')
  const html = render(ChatComposer, { prompt: '行\n'.repeat(6), pendingAttachments: [] })
  const toolbar = html.split('</textarea>')[1]
  assert.match(toolbar, /role="group"[^>]*aria-label="消息操作"/)
  assert.match(toolbar, /添加附件.*发送消息/)
  assert.doesNotMatch(toolbar, /absolute/)
})

test('the reverse proxy leaves multipart overhead above the 32 MiB limit', async () => {
  const { readFileSync } = await import('node:fs')
  const conf = readFileSync('nginx.conf', 'utf8').replace(/#.*/g,'')
  assert.match(conf, /client_max_body_size\s+36m;/)
})


test('a live SSE reconnect carries the owner headers and resumes after the last delivered event', async () => {
  const { createPlanEventSource } = await load('services/api/scholarApi.ts')
  const original = globalThis.fetch
  const calls = [], seen = []
  const frame = (id, type) => 'id: ' + id + '\nevent: plan_event\ndata: ' + JSON.stringify({plan_id:'p',event_type:type}) + '\n\n'
  globalThis.fetch = async (url, options) => {
    calls.push([url, options.headers])
    return new Response(calls.length === 1 ? frame(4,'task_started') : frame(4,'task_started')+frame(5,'plan_completed'))
  }
  let source
  try {
    const result = Promise.withResolvers()
    source = createPlanEventSource('p', {
      onPlanEvent(event) {
        seen.push(event.event_type)
        if (event.event_type==='plan_completed') result.resolve()
      },
      onError: () => result.reject(new Error('lost the stream')),
    }, {userId:'guest-fixture', sessionId:'s'})
    await result.promise
    assert.deepEqual(seen,['task_started','plan_completed'])
    assert.equal(calls.length,2)
    assert.match(calls[1][0], /after=4/)
    for (const [,headers] of calls) {
      assert.equal(headers['X-User-Id'],'guest-fixture')
      assert.equal(headers['X-Session-Id'],'s')
    }
  } finally {
    source?.close()
    globalThis.fetch = original
  }
})

test('plan restoration uses the durable graph and does not execute it again', async () => {
  const { restorePlan } = await load('services/api/scholarApi.ts')
  const { httpClient } = await load('services/api/httpClient.ts')
  const adapter = httpClient.defaults.adapter
  const history = ['plan_failed','task_retry_requested','plan_started','task_started'].map(event_type=>({event_type,plan_id:'p'}))
  const graph = {id:'p',status:'in_progress'}
  const calls = []
  try {
    httpClient.defaults.adapter = async config => {
      assert.equal(config.method,'get')
      assert.equal(config.headers['X-User-Id'],'guest-fixture')
      calls.push(config.url)
      return {status:200,data:config.url.endsWith('/events') ? {events:history} : {plan_graph:graph}}
    }
    const state = await restorePlan('p', {userId:'guest-fixture',sessionId:'s'}, new AbortController().signal)
    assert.deepEqual(calls,['/api/plans/p/events','/api/plans/p'])
    assert.deepEqual(state.graph,graph)
    assert.equal(state.cursor,4)
    assert.deepEqual(state.recent,history.slice(2))
  } finally { httpClient.defaults.adapter = adapter }
})

async function capture(id) {
  const { readFileSync } = await import('node:fs')
  return JSON.parse(readFileSync('../backend/internal/demo/fixtures/' + id + '.json', 'utf8'))
}

test('all 33 recorded nodes retain ordered log messages, retries or lifecycle evidence', async () => {
  const { recordedLogs } = await load('contracts/events.ts')
  const { graphTaskToTask } = await load('features/plan-graph/buildGraphLayout.tsx')
  const { executionReducer } = await load('app/hooks/useScholarRuntime.ts')
  let fallback = 0
  for (const [id, count] of [['attention',35],['debug',24],['benchmark',17]]) {
    const {events,plan} = await capture(id)
    const logs = recordedLogs(events)
    const tasks = plan.nodes.map(graphTaskToTask)
    const state = executionReducer(undefined, { type:'hydrate', tasks, recorded:logs })
    assert.equal(Object.keys(logs).length,11)
    assert.equal(events.filter(e=>e.event_type==='task_log').length,count)
    for (const task of tasks) {
      assert.ok(Array.isArray(task.RequiredArtifacts) && Array.isArray(task.OutputArtifacts))
      const log = state.nodeStates[task.ID].logs
      const records = events.filter(e=>e.task_id===task.ID && ['task_log','task_retrying'].includes(e.event_type))
      if (!records.some(e=>e.event_type==='task_log')) {
        fallback++
        assert.match(log,/开始[\s\S]*产物[\s\S]*完成/)
        for (const key of task.OutputArtifacts) assert.ok(log.includes(key),key)
      }
      let pos = 0
      for (const {payload} of records) {
        const line = payload.message || payload.error
        const start = log.indexOf(line, pos)
        assert.ok(start >= 0,line)
        pos = start + line.length
      }
    }
  }
  assert.equal(fallback,8)
})

test('static cases separate completion from conclusions and expose real producer links', async () => {
  const { GraphPanel } = await load('features/plan-graph/GraphPanel.tsx')
  const { buildGraphLayout } = await load('features/plan-graph/buildGraphLayout.tsx')
  const { ExecutionSidebar } = await load('features/execution/ExecutionSidebar.tsx')
  for (const [id, conclusion, checks] of [
    ['attention','1 已验证 · 1 缺少资产',[[4,['预算上限','5 选 2','剪枝 3 项','基线 + 4 变体','资产核查','模型评价理由','确定性筛选','module','data_scale','按类别','-12.7%','-21.427553%']]]],
    ['debug','0 已验证 · 2 条件未核实 · 1 与证据矛盾 · 5 不可验证',[[1,['人工复核注记','展示状态已依人工复核修正','仅获数值支持','实验条件仍缺独立证明','录制初版注记','幻觉字段标注','Yishihao Shi']],[8,['1 条执行语句','1 条注释','235063c3','208cba48','+    temperatures']],[9,['人工复核注记','展示状态已依人工复核修正','仅获数值支持','实验条件仍缺独立证明','录制初版注记','幻觉字段标注','2025-04-05','Scholar2B v1.3.0']],[10,['no_change','无测量值']]]],
    ['benchmark','独立重算 0.8667',[[8,['1 次调度','适配器修复 0 次','工作区指纹变化','repository files changed','前 8 条']],[10,['f8d248bf','d0388ef1','仅存预测文件路径']]]],
  ]) {
    const recordedCase = await capture(id)
    const layout = buildGraphLayout(recordedCase.plan)
    const panel = render(GraphPanel,{...layout, recordedCase,readOnly:true})
    assert.ok(panel.includes('11/11 步骤完成') && panel.includes(conclusion),id)
    for (const [step, facts] of checks) {
      const task = layout.nodes.find(n=>n.id===recordedCase.plan.nodes[step-1].id).data.task
      const html = render(ExecutionSidebar,{selectedTask:task,readOnly:true,recordedCase,displayMode:'report',
        reviewNote:recordedCase.review_notes?.[task.Type],executionResult:task.Result,executionStructuredData:task.StructuredData})
      for (const fact of facts) assert.ok(html.includes(fact),id+' '+fact)
      if (id==='debug' && [1,9].includes(step)) {
        assert.equal(html.match(/人工复核注记/g)?.length, 1)
        assert.doesNotMatch(html, /后续复核补注|录制时核查注记/)
        assert.match(html, /<details><summary[^>]*>录制初版注记.*均已被门禁判为 unverifiable。<\/details>/)
      }
      if (step===8 && id==='benchmark') assert.ok(html.includes(recordedCase.plan.nodes[0].id))
    }
  }
})

test('compact debug distinguishes references and measurements and sorts contradictions first', async () => {
  const { ClaimEvidenceGraphView } = await load('features/claim-evidence/ClaimEvidenceGraphView.tsx')
  const recordedCase = await capture('debug')
  const rawGraph = recordedCase.plan.artifacts.claim_evidence_graph.value
  const html = render(ClaimEvidenceGraphView,{rawGraph,compact:true,recordedCase})
  for (const fact of ['引用覆盖率 17/17','6 条含观测值','展示状态已依人工复核修正','当前已验证 0/8','录制时自动判定对照：2/8 已通过','条件未核实（人工复核修正）','录制时自动判定：已通过（历史对照）','两项仅获数值支持','15-bin','人工复核注记','模型自评置信度']) assert.ok(html.includes(fact),fact)
  assert.ok(!html.includes('录制时核查注记'))
  assert.equal(html.match(/aria-pressed=/g)?.length,6)
  assert.ok(html.indexOf('claim-003')<html.indexOf('claim-001'))
  assert.ok(html.includes(recordedCase.plan.artifacts.run_metrics.producer_task_id))
})

test('historical appendix lists four downgrades and all six measured models',async()=>{
  const {default:Appendix} = await load('features/eval-appendix/EvalAppendix.tsx')
  const html = render(Appendix,{})
  assert.equal(html.match(/verified → unverifiable/g)?.length,4)
  for (const text of ['工程契约回归','成本初筛','1 道对抗题','不外推真实论文复现成功率','ce-22','ce-25','ce-29','未提供','168','191','qwen-plus','qwen-flash','deepseek-v4.1-flash','qwen4-max','qwen3-coder-flash','kimi-k2.7-code']) assert.ok(html.includes(text),text)
})

test('public routes override task keywords, while attachments and unrecognised modes retain auto routing', async () => {
  const { sendRoute } = await load('app/hooks/useScholarChatFlow.ts')
  const q = '为什么运行成功不能说明论文结论成立？'
  assert.equal(sendRoute(q, 'chat', 0), 'chat')
  assert.equal(sendRoute('你好','plan',0),'plan')
  for (const mode of ['auto',undefined,{type:'click'}]) {
    assert.equal(sendRoute(q,mode,0),'plan')
    assert.equal(sendRoute('你好',mode,0),'chat')
    assert.equal(sendRoute('你好',mode,1),'plan')
  }
  const {DemoChat} = await load('app/components/DemoChat.tsx')
  const html = render(DemoChat,{demo:{},chat:{prompt:'',chatHistory:[]}})
  assert.match(html,/aria-pressed="true"[^>]*>问答/)
  assert.match(html,/查看审批说明/)
})

test('stable node deep links and explicit navigation with mobile overview', async () => {
  const { initialCase, linkedTask } = await load('contracts/recording.ts')
  const { CaseDetail } = await load('app/components/CaseBrowser.tsx')
  const { DemoTopBar } = await load('app/components/DemoTopBar.tsx')
  const cases = await Promise.all(['attention','debug','benchmark'].map(capture))
  const selected = cases[2]
  assert.equal(initialCase(cases,'?mode=live&case=debug'),null)
  assert.equal(initialCase(cases,'?case=x').id,'attention')
  assert.equal(initialCase(cases,'?case=benchmark').id,'benchmark')
  for (const task of [selected.plan.nodes[0].id,'dataset_profile']) {
    const link = linkedTask(selected,'?case=benchmark&task='+task+'&tab=report')
    assert.equal(link.explicit,true)
    assert.equal(link.id,selected.plan.nodes[0].id)
    assert.equal(link.mode,'report')
  }
  for (const search of ['', '?case=benchmark','?task=unknown','?task=']) assert.ok(!linkedTask(selected,search).explicit)
  assert.equal(linkedTask(selected,'?task=unknown&tab=code').id,selected.default_selected_task_id)
  assert.equal(linkedTask(selected,'?task=dataset_profile&tab=evidence').mode,undefined)
  const bar = render(DemoTopBar,{demo:{cases},selected})
  assert.doesNotMatch(bar,/<select/)
  assert.match(bar,/使用手册/)
  const overview = render(CaseDetail,{cases,selected})
  assert.match(overview,/11\/11 步骤完成[\s\S]+查看流程拓扑/)
  assert.ok(overview.includes(selected.plan.nodes[0].id))
})

test('public cancel, conflict resync, stale approval and duplicate submission guards', async () => {
  const {useScholarRuntime} = await load('app/hooks/useScholarRuntime.ts')
  const {httpClient} = await load('services/api/httpClient.ts')
  const adapter = httpClient.defaults.adapter
  let runtime
  const calls=[],updates=[]
  function Capture(){
    runtime=useScholarRuntime({readOnly:true,nodes:[],setNodes(){},identity:{},appendChatMessage(){},
      onApproved:id=>updates.push('approved '+id),onCanceled:id=>updates.push('canceled '+id)})
    return null
  }
  try {
    render(Capture)
    httpClient.defaults.adapter=async config=>{
      calls.push(config.url)
      return {status:200,data:{plan_id:'p'}}
    }
    await Promise.all([runtime.handleCancelPlan('p'),runtime.handleApproveAndRun('p')])
    assert.deepEqual(calls,['/api/plans/p/cancel'])
    assert.deepEqual(updates,['canceled p'])
    httpClient.defaults.adapter=async config=>{
      calls.push(config.url)
      if(config.method==='post') throw {response:{status:409}}
      return {status:200,data:{plan_graph:{id:'p',status:'canceled'}}}
    }
    await runtime.handleApproveAndRun('p')
    assert.deepEqual(calls.slice(1),['/api/plans/p/approve','/api/plans/p'])
    assert.deepEqual(updates,['canceled p','canceled p'])
    httpClient.defaults.adapter=async()=>({status:200,data:{plan_id:'p'}})
    const pending=runtime.handleApproveAndRun('p')
    runtime.resetRuntimeState()
    await pending
    assert.equal(updates.length,2)
  } finally {httpClient.defaults.adapter=adapter}
})

test('public canceled plan wins over recorded approval, including in the view model', async () => {
  const { GraphPanel } = await load('features/plan-graph/GraphPanel.tsx')
  const { ScholarRuntimeProvider } = await load('app/context/ScholarRuntimeProvider.tsx')
  const { useGraphExecutionViewModel } = await load('app/viewModels/useGraphExecutionViewModel.ts')
  function Panel({status}) {
    const {graphPanelProps} = useGraphExecutionViewModel({activePlanId:'p',activePlanStatus:status,layout:{},readOnly:true,nodes:[],edges:[]})
    return createElement(GraphPanel,graphPanelProps)
  }
  const state={executionState:{approvalResolved:true,displayMode:'logs'}}
  const show=status=>render(ScholarRuntimeProvider,{value:{state,actions:{}},children:createElement(Panel,{status})})
  assert.match(show('pending'),/取消计划/)
  assert.match(show('expired'),/计划已过期或因服务重启被清理，请重新生成/)
  assert.doesNotMatch(show('expired'),/已审批|取消计划|审批计划/)
  assert.match(show('canceled'),/计划已取消/)
  assert.doesNotMatch(show('canceled'),/已审批|取消计划/)
})

test('paused replay ignores queued ticks and resumes once', async () => {
  const {useScholarRuntime}=await load('app/hooks/useScholarRuntime.ts')
  const {events}=await capture('benchmark')
  let runtime,queued,timers=0
  const original=globalThis.window
  try{
    globalThis.window={setTimeout(cb){queued=cb;return ++timers},clearTimeout(){}}
    function Capture(){runtime=useScholarRuntime({readOnly:true,nodes:[],setNodes(){}});return null}
    render(Capture)
    runtime.replay([],events)
    runtime.pauseReplay()
    queued()
    assert.equal(timers,1)
    runtime.resumeReplay()
    assert.equal(timers,2)
    runtime.resetRuntimeState()
    queued()
    assert.equal(timers,2)
  }finally{globalThis.window=original}
})

test('static requests omit credentials, share pending work, synchronously hit and retry failures', async()=>{
  const {getDemoCase,cachedDemoCase}=await load('services/api/scholarApi.ts')
  const previous=globalThis.fetch
  let calls=0
  const response=Promise.withResolvers()
  try {
    globalThis.fetch=(url,options)=>{
      calls++
      assert.match(url,/^http:\/\/localhost:8080\/api\/demo\/cases\/attention$/)
      assert.equal(options.credentials,'omit')
      return calls===1?Promise.resolve(new Response('',{status:503})):response.promise
    }
    await assert.rejects(getDemoCase('attention'))
    const first=getDemoCase('attention')
    assert.equal(first,getDemoCase('attention'))
    assert.equal(cachedDemoCase('attention'),undefined)
    response.resolve(Response.json(await capture('attention')))
    const item=await first
    assert.equal(cachedDemoCase('attention'),item)
    assert.equal(await getDemoCase('attention'),item)
    assert.equal(calls,2)
  } finally { globalThis.fetch=previous }
})

test('client markdown lives outside the synchronous workspace, with safe rich output',async()=>{
  const {readFileSync}=await import('node:fs')
  for(const file of ['app/ScholarApp','features/chat/ChatMessageList','features/execution/ExecutionSidebar']){
    assert.doesNotMatch(readFileSync('src/'+file+'.tsx','utf8'),/katex\.min\.css|from 'react-markdown'|from 'rehype-katex'|from '.*RichMarkdown'/)
  }
  const {default:Rich}=await load('features/shared/RichMarkdown.tsx')
  const html=render(Rich,{text:'![x](https://example.invalid/i) [source](https://example.invalid/) [bad](javascript:bad)\n\n|a|b|\n|-|-|\n|hello|world|',readOnly:true})
  assert.doesNotMatch(html,/<img|javascript:/)
  assert.match(html,/target="_blank" rel="noopener noreferrer"/)
  assert.match(html,/class="table-scroll"><table/)
})

test('default recorded reports show measurements synchronously and defer Markdown until opened', async () => {
  const { ExecutionSidebar } = await load('features/execution/ExecutionSidebar.tsx')
  const { graphTaskToTask } = await load('features/plan-graph/buildGraphLayout.tsx')
  for (const id of ['debug', 'benchmark']) {
    const recordedCase = await capture(id)
    const selectedTask = graphTaskToTask(recordedCase.plan.nodes.find(n=>n.id===recordedCase.default_selected_task_id))
    const props = { recordedCase, selectedTask, readOnly:true, executionResult:selectedTask.Result,
      executionStructuredData:selectedTask.StructuredData }
    const html = render(ExecutionSidebar, {...props,displayMode:'report'})
    assert.ok(html.includes('展开录制报告原文'))
    assert.ok(html.includes(id==='debug' ? '补丁 Diff' : '适配器报告'))
    assert.ok(!html.includes(selectedTask.Result.split('\n')[0]))
    assert.ok(render(ExecutionSidebar,{...props,displayMode:'report-expanded'}).includes(selectedTask.Result.split('\n')[0]))
  }
})

test('switching the case never mounts a report from the previous plan before layout hydration',async()=>{
  const { ExecutionSidebar } = await load('features/execution/ExecutionSidebar.tsx')
  const { graphTaskToTask } = await load('features/plan-graph/buildGraphLayout.tsx')
  const old = await capture('debug')
  const task = graphTaskToTask(old.plan.nodes.find(n=>n.id===old.default_selected_task_id))
  const html = render(ExecutionSidebar,{recordedCase:await capture('benchmark'),selectedTask:task,readOnly:true,
    executionResult:task.Result,executionStructuredData:task.StructuredData,displayMode:'report'})
  assert.equal(html, '')
})

test('the benchmark card discloses what is retained', async () => {
  const { CaseBrowser } = await load('app/components/CaseBrowser.tsx')
  const html = render(CaseBrowser, { cases: [await capture('benchmark')] })
  assert.match(html, /8 条预检.*30 条正式评测.*原始数据哈希.*Go 独立重算.*仅保存预测文件路径/)
  assert.doesNotMatch(html, /30 条评论的预测/)
})

test('debug shows temperature calibration on the card, case heading and other-case link', async () => {
  const { CaseBrowser, CaseDetail } = await load('app/components/CaseBrowser.tsx')
  const cases = await Promise.all(['attention', 'debug', 'benchmark'].map(capture))
  const title = '温度校准 · 论文代码调试'
  const cards = render(CaseBrowser, { cases })
  assert.ok(cards.includes(title))
  assert.ok(render(CaseDetail, { cases, selected: cases[1] }).includes('>' + title + '</h1>'))
  assert.ok(render(CaseDetail, { cases, selected: cases[0] }).split('其他案例')[1].includes(title))
  assert.ok(cards.includes(cases[0].title) && cards.includes(cases[2].title))
  assert.equal(cases[1].title, '论文代码调试')
})

test('attention and benchmark identify human corrections without changing the recorded notes', async () => {
  const { ExecutionSidebar } = await load('features/execution/ExecutionSidebar.tsx')
  const { graphTaskToTask } = await load('features/plan-graph/buildGraphLayout.tsx')
  for (const id of ['attention', 'benchmark']) {
    const recordedCase = await capture(id)
    const task = graphTaskToTask(recordedCase.plan.nodes[10])
    const reviewNote = recordedCase.review_notes[task.Type]
    const html = render(ExecutionSidebar, { recordedCase, selectedTask: task, readOnly: true, reviewNote,
      displayMode: id === 'attention' ? 'evidence' : 'report',
      executionResult: task.Result, executionStructuredData: task.StructuredData })
    assert.equal(html.match(/人工复核注记/g)?.length, 1, id)
    assert.ok(html.includes(reviewNote))
    assert.doesNotMatch(html, /录制时核查注记|录制初版注记/)
  }
})

test('both evidence views anchor controls on the right and retain the appropriate reset', async () => {
  const { ClaimEvidenceGraphView } = await load('features/claim-evidence/ClaimEvidenceGraphView.tsx')
  const recordedCase = await capture('debug')
  const rawGraph = recordedCase.plan.artifacts.claim_evidence_graph.value
  for (const expanded of [true, false]) {
    const html = render(ClaimEvidenceGraphView, { rawGraph, recordedCase, expanded })
    const controls = html.match(/class="([^"]*react-flow__controls horizontal[^"]*)"/)?.[1]
    assert.match(controls, /\bright\b/)
    assert.ok(html.includes('aria-label="' + (expanded ? 'Fit View' : '回到总览顶部') + '"'))
  }
})

test('debug patch links to the verdict and evidence has one labeled fullscreen action and a static legend', async () => {
  const { ExecutionSidebar } = await load('features/execution/ExecutionSidebar.tsx')
  const { graphTaskToTask } = await load('features/plan-graph/buildGraphLayout.tsx')
  const recordedCase = await capture('debug')
  const show = (i, displayMode) => {
    const task = graphTaskToTask(recordedCase.plan.nodes[i])
    return render(ExecutionSidebar, { recordedCase, selectedTask:task, displayMode, readOnly:true, onJump(){},
      executionResult:task.Result, executionStructuredData:task.StructuredData })
  }
  const patch = show(7,'report')
  assert.match(patch,/查看 8 项主张裁决/)
  assert.ok(patch.includes('data-task-id="'+recordedCase.plan.nodes[10].id+'"'))
  assert.equal(show(10,'evidence').match(/aria-label="全屏查看三泳道证据图"/g)?.length,1)
  const expanded = show(10,'evidence-expanded')
  assert.match(expanded, /value="claim-003" selected=""/)
  assert.match(expanded, /论文主张<.*独立判定准则<.*运行证据<.*react-flow__/)
  assert.match(expanded, /claim-003.criterion-01<\/span><span/)
})

test('public planning distinguishes planner sources, effective budgets and approval triggers', async () => {
  const { GraphPanel } = await load('features/plan-graph/GraphPanel.tsx')
  const budget = { ablation_max_experiments:2, ablation_max_gpu_minutes:0, ablation_max_wall_minutes:20 }
  function show(source, constraints, requiresApproval=true) {
    return render(GraphPanel,{nodes:[],edges:[],readOnly:true,requiresApproval,
      intentContext:{intent_type:'Paper_Reproduction',source:'rule_fallback',entities:{paper_title:'LoRA',paper_arxiv_id:'2106.09685'},constraints},
      livePlan:{planning_source:source,nodes:[{type:'ablation_design',inputs:budget}]}})
  }
  for (const [source,label] of [['template','确定性流程模板'],['llm','LLM 动态编排'],['template_fallback','模板兜底']]) {
    const html = show(source,{reproduction_mode:'full'})
    for (const fact of [label,'已识别目标与约束','LoRA','2106.09685','2 组','GPU 0 分钟','总时长 20 分钟',
      '全量复现','训练成本','公网仅记录','不执行','smoke']) assert.ok(html.includes(fact),fact)
    assert.doesNotMatch(html,/rule_fallback/)
    const badge = html.match(/<span class="([^"]+)">规划来源 · /)[1]
    if (source === 'template_fallback') assert.match(badge, /bg-amber-50.*text-amber-900/)
    else assert.doesNotMatch(badge, /amber/)
  }
  const fromContext = render(GraphPanel,{nodes:[],edges:[],readOnly:true,livePlan:{nodes:[]},
    intentContext:{entities:{},constraints:{ablation_max_wall_minutes:35,ablation_max_experiments:4}}})
  assert.match(fromContext,/4 组.*总时长 35 分钟/)
  assert.doesNotMatch(show(undefined,{}),/smoke|全量复现|确定性流程模板/)
  assert.match(show('llm',{}),/审批策略/)
  assert.doesNotMatch(show('template',{reproduction_mode:'full'},false),/审批计划|建议改用/)
})

test('public plan messages explain only requested boundaries and chat retains its single-turn notice', async () => {
  const { publicPlanMessage } = await load('contracts/workspace.ts')
  const simple = publicPlanMessage({user_intent:'复现论文'})
  assert.match(simple,/选择流程节点查看分工和依赖/)
  assert.doesNotMatch(simple,/打开流程|上传|私有数据/)
  for (const prompt of ['上传本地 PDF，直接执行，缺少私有数据','读取本地文件并运行代码，没有数据集']) {
    const message=publicPlanMessage({user_intent:prompt})
    for (const fact of ['上传','不执行代码','缺失或私有数据']) assert.ok(message.includes(fact),fact)
  }
  const { DemoChat } = await load('app/components/DemoChat.tsx')
  const html = render(DemoChat,{demo:{live_llm_enabled:true},chat:{prompt:'',chatHistory:[{role:'user',text:'你好'}]}})
  assert.match(html,/单轮问答无多轮记忆 · 仅保留本页记录 · 公网不执行代码/)
})

test('only template fallback explains the rejected model output in the chat reply', async () => {
  const { publicPlanMessage } = await load('contracts/workspace.ts')
  const warning = '模型输出未通过结构校验，已自动回退至兜底模板。'
  const message = publicPlanMessage({ planning_source: 'template_fallback', user_intent: '整理笔记坏格式' })
  assert.ok(message.includes(warning))
  assert.match(message, /选择流程节点查看分工和依赖/)
  for (const planning_source of ['llm', 'template', undefined]) {
    assert.doesNotMatch(publicPlanMessage({ planning_source }), /结构校验|兜底/)
  }
})

test('public decisions expire only the requested plan on 404 or a missing conflict refresh', async () => {
  const {useScholarRuntime} = await load('app/hooks/useScholarRuntime.ts')
  const {httpClient} = await load('services/api/httpClient.ts')
  const adapter = httpClient.defaults.adapter
  let runtime
  const expired=[],messages=[]
  function Capture(){
    runtime=useScholarRuntime({readOnly:true,nodes:[],setNodes(){},identity:{},appendChatMessage:m=>messages.push(m.text),
      onExpired:id=>expired.push(id)})
    return null
  }
  try {
    render(Capture)
    for (const status of [401,403,404,409]) {
      httpClient.defaults.adapter=async ({method})=>{throw {response:{status:method==='get'?404:status}}}
      await runtime.handleApproveAndRun('approve-'+status)
      await runtime.handleCancelPlan('cancel-'+status)
    }
    const pending=runtime.handleCancelPlan('old')
    runtime.resetRuntimeState()
    await pending
    assert.deepEqual(expired,['approve-404','cancel-404','approve-409','cancel-409'])
    assert.equal(messages.filter(m=>m.includes('计划已过期')).length,4)
    assert.equal(messages.length,8)
  } finally {httpClient.defaults.adapter=adapter}
})

test('pending chat and plan requests preserve the draft through the initial send render', async () => {
  const {useScholarChatFlow} = await load('app/hooks/useScholarChatFlow.ts')
  const {httpClient} = await load('services/api/httpClient.ts')
  const adapter = httpClient.defaults.adapter
  try {
    for (const route of ['chat','plan']) {
      for (const status of [401,429,503,0]) {
        httpClient.defaults.adapter=async()=>{throw status ? {response:{status}} : Error('timeout')}
        let pending, draft
        function Capture() {
          const chat = useScholarChatFlow({readOnly:true})
          const cursor = useRef(0)
          if (!cursor.current++) chat.setPrompt('  保留草稿  ')
          else if(cursor.current===2) pending=chat.handleSendMessage(route)
          else draft=chat.prompt
          return null
        }
        render(Capture)
        await pending
        assert.equal(draft,'  保留草稿  ')
      }
    }
  } finally {httpClient.defaults.adapter=adapter}
})

test('ablation table avoids horizontal table-scroll and renders node 09 markdown, cpu metrics and raw toggle', async () => {
  const { ExecutionSidebar } = await load('features/execution/ExecutionSidebar.tsx')
  const { graphTaskToTask } = await load('features/plan-graph/buildGraphLayout.tsx')
  const { default: RichMarkdown } = await load('features/shared/RichMarkdown.tsx')
  const attention = await capture('attention')
  const n4 = graphTaskToTask(attention.plan.nodes[3])
  const ablationHtml = render(ExecutionSidebar, {
    recordedCase: attention, selectedTask: n4, readOnly: true, displayMode: 'report',
    executionResult: n4.Result, executionStructuredData: n4.StructuredData,
  })
  assert.match(ablationHtml, /class="ablation-table"/)
  assert.doesNotMatch(ablationHtml, /class="table-scroll"/)
  assert.match(ablationHtml, /资产核查/)
  assert.match(ablationHtml, /剪枝 3 项/)

  const n9 = graphTaskToTask(attention.plan.nodes[8])
  const n9Html = render(ExecutionSidebar, {
    recordedCase: attention, selectedTask: n9, readOnly: true, displayMode: 'report',
    executionResult: n9.Result, executionStructuredData: n9.StructuredData,
  })
  assert.match(n9Html, /CPU 消融 · 1 次运行 · 基线 \+ 4 变体/)
  assert.match(n9Html, />查看原文</)

  const rich = render(RichMarkdown, { text: n9.Result, readOnly: true })
  assert.match(rich, /<h2>论文代码调试 · passed<\/h2>/)
  assert.match(rich, /<table>/)
  assert.match(rich, /language-json/)
  assert.match(rich, /(?:&quot;|")comparisons_percent_vs_baseline(?:&quot;|"):/)
})

test('attention node 10, benchmark node 11 and evidence labels disclose hallucinations and self-rated confidence without mid-word truncation', async () => {
  const { compactText } = await load('contracts/recording.ts')
  const { ClaimEvidenceGraphView } = await load('features/claim-evidence/ClaimEvidenceGraphView.tsx')
  const { ExecutionSidebar } = await load('features/execution/ExecutionSidebar.tsx')
  const { graphTaskToTask } = await load('features/plan-graph/buildGraphLayout.tsx')
  const { CaseDetail } = await load('app/components/CaseBrowser.tsx')

  assert.equal(compactText('Transformer achieves 28.4 BLEU on WMT14 English->German translation', 36), 'Transformer achieves 28.4 BLEU on...')
  const attention = await capture('attention')
  const n10 = graphTaskToTask(attention.plan.nodes[9])
  const n10Html = render(ExecutionSidebar, {
    recordedCase: attention, selectedTask: n10, readOnly: true, displayMode: 'report',
    reviewNote: attention.review_notes?.[n10.Type], executionResult: n10.Result,
  })
  assert.match(n10Html, /幻觉字段标注.*2025-04-05/)

  const benchmark = await capture('benchmark')
  const n11 = graphTaskToTask(benchmark.plan.nodes[10])
  const n11Html = render(ExecutionSidebar, {
    recordedCase: benchmark, selectedTask: n11, readOnly: true, displayMode: 'report',
    reviewNote: benchmark.review_notes?.[n11.Type], executionResult: n11.Result,
  })
  assert.match(n11Html, /幻觉字段标注.*7a9c1d\.\.\.f3e8b2.*2025-04-05/)

  const debug = await capture('debug')
  const graphHtml = render(ClaimEvidenceGraphView, {
    rawGraph: debug.plan.artifacts.claim_evidence_graph.value,
    recordedCase: debug,
    expanded: true,
  })
  assert.match(graphHtml, /模型自评置信度 100%（非校准概率）/)
  assert.match(graphHtml, /异常与未核实项优先置顶显示/)

  for (const c of [attention, debug, benchmark]) {
    const detailHtml = render(CaseDetail, { selected: c, cases: [attention, debug, benchmark] })
    assert.equal(detailHtml.includes('可控测试夹具'), c.id !== 'attention')
    assert.ok(detailHtml.includes(c.commit_sha.slice(0, 10)))
    assert.ok(detailHtml.includes(`title="${c.commit_sha}"`))
  }
})

test('tour bar renders four shortcuts and approval preset never calls llm automatically', async () => {
  const { DemoTourBar } = await load('app/components/DemoTopBar.tsx')
  const { DemoChat } = await load('app/components/DemoChat.tsx')
  const { httpClient } = await load('services/api/httpClient.ts')
  const tourHtml = render(DemoTourBar, { onBudget(){}, onEvidence(){}, onEval(){}, onApproval(){}, onCollapse(){} })
  for (const label of ['15秒导览', '预算 5选2', '证据溯源', '模型 Eval', '审批体验', '收起']) {
    assert.ok(tourHtml.includes(label), label)
  }
  const adapter = httpClient.defaults.adapter
  let networkCalls = 0
  try {
    httpClient.defaults.adapter = async () => { networkCalls++; return { status: 200, data: {} } }
    const chatHtml = render(DemoChat, {
      demo: { live_llm_enabled: false, access_required: false, unlocked: true, cases: [] },
      chat: { prompt: '完整复现 Attention', chatHistory: [], loading: false, setPrompt(){} },
      preset: { key: 1, route: 'plan', openApprovalGuide: true },
    })
    assert.match(chatHtml, /aria-pressed="true"[^>]*>规划/)
    assert.match(chatHtml, /不会自动调用付费模型/)
    assert.equal(networkCalls, 0)
  } finally { httpClient.defaults.adapter = adapter }
})

test('late plan cancel resolves onto the original plan card instead of trailing after a newer question', async () => {
  const { appendOrUpdatePlanMessage } = await load('app/hooks/useScholarChatFlow.ts')
  const { useScholarRuntime } = await load('app/hooks/useScholarRuntime.ts')
  const { ChatMessageList } = await load('features/chat/ChatMessageList.tsx')
  const { httpClient } = await load('services/api/httpClient.ts')
  const adapter = httpClient.defaults.adapter
  const cancelGate = Promise.withResolvers()
  let runtime
  let history = [
    { role: 'user', text: 'QUESTION_A' },
    { role: 'system', planId: 'plan-a', text: '计划已生成。' },
  ]

  try {
    httpClient.defaults.adapter = async (config) => {
      if (config.url === '/api/plans/plan-a/cancel') {
        await cancelGate.promise
        return { status: 200, data: { plan_id: 'plan-a' } }
      }
      throw new Error('unexpected url: ' + config.url)
    }

    function Harness() {
      runtime = useScholarRuntime({
        readOnly: true, nodes: [], setNodes(){}, identity: { userId: 'u', sessionId: 's' },
        appendChatMessage: msg => { history = appendOrUpdatePlanMessage(history, msg) },
        onApproved(){}, onCanceled(){}, onExpired(){},
      })
      return null
    }
    render(Harness)

    const cancelPromise = runtime.handleCancelPlan('plan-a')
    history = appendOrUpdatePlanMessage(history, { role: 'user', text: 'QUESTION_B' })
    history = appendOrUpdatePlanMessage(history, { role: 'system', text: 'ANSWER_B' })
    cancelGate.resolve()
    await cancelPromise

    assert.equal(history.length, 4)
    assert.equal(history[1].planDecisionText, '计划已取消。')
    assert.equal(history[3].text, 'ANSWER_B')

    const html = render(ChatMessageList, { readOnly: true, loading: false, chatHistory: history })
    const cancelPos = html.indexOf('计划已取消。')
    const answerBPos = html.indexOf('ANSWER_B')
    assert.ok(cancelPos > 0 && cancelPos < answerBPos)
    assert.match(html, /data-plan-decision="true"/)
  } finally { httpClient.defaults.adapter = adapter }
})
