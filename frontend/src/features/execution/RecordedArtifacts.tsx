import type { PlanGraph, Task } from '../../contracts/api';
import { debugNote, producer, taskLabel } from '../../contracts/recording';
import type { DemoCase } from '../../contracts/workspace';

export interface RecordingProps {
  recordedCase?: { id?: string; plan?: Pick<PlanGraph, 'nodes' | 'artifacts'> };
  onJump?: (id: string) => void;
}

export function ArtifactList({ task, recordedCase, onJump, arrived }: RecordingProps & { task: Task; arrived?: Record<string, string> }) {
  const plan = recordedCase?.plan;
  if (!plan) return null;
  const available = (key: string) => !arrived || Object.hasOwn(arrived, key);
  const inputs = (task.RequiredArtifacts ?? []).filter(available);
  const outputs = (task.OutputArtifacts ?? []).filter(available);
  return <details className="artifact-list shrink-0 text-xs text-slate-700">
    <summary className="cursor-pointer py-2 font-medium">上游输入 {inputs.length} · 输出产物 {outputs.length}</summary>
    <div className="max-h-[26dvh] overflow-auto rounded-lg border border-slate-200 px-3">
      {[inputs, outputs].map((keys, i) => <section key={i} className="py-2">
        <b>{i ? '输出 → 下游节点' : '输入 ← 上游节点'}</b>
        {!keys.length && <span> · 无</span>}
        {keys.map(key => {
          const source = producer(plan, key);
          const targets = i ? plan.nodes.filter(node => node.required_artifacts?.includes(key)) : source ? [source] : [];
          return <div key={key} className="mt-2 border-t border-slate-100 pt-1 leading-5">
            <code className="block">{key}{!arrived && !plan.artifacts?.[key]?.value && (key === 'rerun_metrics' ? ' · 无测量值' : ' · 未记录值')}</code>
            {targets.map(node => <button key={node.id} data-task-id={node.id} className="mr-3 text-left text-blue-700 underline"
              onClick={() => onJump?.(node.id)}>{taskLabel(node.name)}</button>)}
          </div>;
        })}
      </section>)}
    </div>
  </details>;
}

export function ReviewNote({ note, debug, dense }: { note?: string; debug?: boolean; dense?: boolean }) {
  if (!debug && !note) return null;
  return <div className={`rounded-lg border border-amber-200 bg-amber-50 px-3 text-xs leading-5 text-amber-950 wrap-anywhere ${dense ? 'mt-1 py-1' : 'my-2 py-2'}`}>
    <strong>人工复核注记</strong> · {debug ? debugNote : note}
    {debug && note && <details><summary className="cursor-pointer">录制初版注记（已更正）</summary>{note}</details>}
  </div>;
}

export function HallucinationNote({ note }: { note?: string }) {
  if (!note) return null;
  return <div className="my-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs leading-5 text-rose-950 wrap-anywhere">
    <strong>幻觉字段标注</strong> · {note}
  </div>;
}

interface Candidate {
  id: string; category?: string; title: string; score: number; estimated_minutes: number;
  estimated_gpu_minutes: number; evaluation_reason: string;
}

function candidateTag(candidate: Candidate) {
  if (candidate.id.includes('missing') || /audit|asset/i.test(candidate.title)) {
    return { label: '资产核查', cls: 'bg-amber-100 text-amber-900' };
  }
  const labels: Record<string, string> = {
    module: '模块消融',
    data_scale: '数据规模',
    runtime_cost: '运行开销',
    seed_stability: '种子稳定',
    parameter: '参数敏感',
  };
  const label = candidate.category ? labels[candidate.category] ?? candidate.category : '';
  return label ? { label, cls: 'bg-blue-50 text-blue-800' } : null;
}

export function Ablation({ data, metrics }: { data: { candidates: Candidate[]; selected: Candidate[] }; metrics?: string }) {
  const { candidates, selected } = data;
  const wall = selected.reduce((sum, c) => sum + c.estimated_minutes, 0);
  const gpu = selected.reduce((sum, c) => sum + c.estimated_gpu_minutes, 0);
  const changes = metrics && JSON.parse(metrics).comparisons_percent_vs_baseline;
  const variants = changes && Object.keys(changes);
  return <section className="case-fact">
    <b>{candidates.length} 选 {selected.length} · 计划估算</b>
    <p>规划按预算 {candidates.length} 选 {selected.length}、剪枝 {candidates.length - selected.length} 项（总耗时 {wall} 分钟，GPU {gpu} 分钟）。按评分、多样性和预算筛选。</p>
    {variants && <>
      <div className="my-2 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-xs leading-5 text-amber-950">
        <b>实际 CPU 脚本输出 · 基线 + {variants.length} 变体</b>
        <p className="mt-0.5">当前 smoke 回放执行预设固定 CPU 变体（{variants.join(' · ')}），未逐项执行候选配置。ToT 选中 module 与 data_scale 两类，smoke 按类别展开固定 CPU 变体。</p>
      </div>
      <p>去掉缩放后，候选理由的 -12.7% 是规划阶段的模型描述。注意力熵实测变化为 {changes.no_scaling.attention_entropy}%。</p>
    </>}
    <details open><summary>查看 {candidates.length} 个候选与筛选依据</summary>
      <div className="ablation-table"><table>
        <thead>
          <tr>
            <th className="w-[4.7rem]">确定性筛选</th>
            <th className="w-[4.2rem]">预算</th>
            <th>候选与核心依据</th>
          </tr>
        </thead>
        <tbody>{candidates.map(c => {
          const kept = selected.some(s => s.id === c.id);
          const tag = candidateTag(c);
          return <tr key={c.id}>
            <td>
              <span className={`inline-block rounded px-1.5 py-0.5 text-[10px] font-semibold ${kept ? 'bg-emerald-100 text-emerald-900' : 'bg-slate-200 text-slate-700'}`}>
                {kept ? '保留' : '剪枝'}
              </span>
              <span className="mt-0.5 block font-mono text-[11px] text-slate-700">{c.score.toFixed(3)}</span>
            </td>
            <td className="whitespace-nowrap">
              <span className="block">{c.estimated_minutes}&nbsp;分钟</span>
              <span className="block text-[11px] text-slate-500">GPU&nbsp;{c.estimated_gpu_minutes}m</span>
            </td>
            <td>
              <div className="wrap-anywhere font-medium text-slate-900">
                {c.title}
                {tag && <span className={`ml-1.5 inline-block whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-semibold ${tag.cls}`}>{tag.label}</span>}
              </div>
              {c.evaluation_reason && <details className="mt-1">
                <summary className="text-[11px]">模型评价理由</summary>
                <p className="mt-1 text-[11px] leading-4 text-slate-600 wrap-anywhere">{c.evaluation_reason}</p>
              </details>}
            </td>
          </tr>;
        })}</tbody>
      </table></div>
    </details>
  </section>;
}

export interface Run {
  run: number; exit_code: number; stderr_preview?: string; stdout_preview?: string;
  source_fingerprint_before: string; source_fingerprint_after: string;
}

interface ResultRow {
  name: string;
  latency_median_ms: number;
  attention_entropy: number;
  output_l2: number;
}

export function CpuResults({ runs }: { runs: Run[] }) {
  let output: { device?: string; results?: ResultRow[] } | undefined;
  try {
    output = runs[0]?.stdout_preview ? JSON.parse(runs[0].stdout_preview) : undefined;
  } catch {
    output = undefined;
  }
  const rows = output?.results;
  if (output?.device !== 'cpu' || !Array.isArray(rows) || !rows.length) return null;
  return <section className="case-fact">
    <b>CPU 消融 · {runs.length} 次运行 · 基线 + {rows.length - 1} 变体</b>
    <div className="replay-table">
      <table>
        <thead><tr><th>配置</th><th>中位延迟<br />ms</th><th>注意力熵</th><th>输出 L2</th></tr></thead>
        <tbody>{rows.map(row => <tr key={row.name}>
          <td>{row.name}</td><td>{row.latency_median_ms}</td><td>{row.attention_entropy}</td><td>{row.output_l2}</td>
        </tr>)}</tbody>
      </table>
    </div>
    <p>结构消融实测，未进行 WMT14 训练或 BLEU 复现。</p>
  </section>;
}

function Patch({ manifest, runs, verdictId, onJump }: { manifest: string; runs: Run[]; verdictId?: string; onJump?: RecordingProps['onJump'] }) {
  const [patch] = JSON.parse(manifest);
  return <section className="case-fact">
    <b>{runs.length} 次运行 · 1 次补丁</b>
    <p>{patch.path} 修改 1 条执行语句和 1 条注释，修复 KeyError。</p>
    {runs.map(run => <details key={run.run}>
      <summary>运行 {run.run} · 退出码 {run.exit_code} · {run.exit_code ? '失败' : '成功'}</summary>
      <pre>{run.stderr_preview || run.stdout_preview}</pre>
    </details>)}
    <details open><summary>补丁 Diff · {patch.path}</summary>
      <pre>{patch.diff.split('\n').filter((line: string) => /^[+-]/.test(line)).join('\n')}</pre>
    </details>
    <details><summary>单文件与工作区指纹对比</summary>
      <p>单文件 SHA-256（补丁前 → 后）</p>
      <code>{patch.before_sha256} → {patch.after_sha256}</code>
      {runs.map(run => <div key={run.run}>
        <p>工作区 · 运行 {run.run}（执行前 → 后）</p>
        <code>{run.source_fingerprint_before} → {run.source_fingerprint_after}</code>
      </div>)}
    </details>
    {verdictId && onJump && <button data-task-id={verdictId} onClick={() => onJump(verdictId)}
      className="mt-2 rounded-lg bg-blue-50 px-3 py-2 font-semibold text-blue-800 hover:underline">查看 8 项主张裁决 →</button>}
  </section>;
}

// These annotations describe the frozen captures only. Live plans may reuse the same task types.
export function RecordedFacts({ item, task, onJump }: RecordingProps & { item: DemoCase; task: Task }) {
  const data = item.plan?.artifacts;
  if (!data) return null;
  const type = task.Type;
  if (item.id === 'attention') {
    if (type === 'ablation_design' && data.ablation_plan?.value && data.run_metrics?.value) {
      return <Ablation data={JSON.parse(data.ablation_plan.value)} metrics={data.run_metrics.value} />;
    }
    if (type === 'paper_code_execute' && data.paper_debug_report?.value) {
      return <CpuResults runs={JSON.parse(data.paper_debug_report.value).runs} />;
    }
    return null;
  }
  if (item.id === 'debug') {
    if (type === 'paper_code_execute' && data.paper_patch_manifest?.value && data.paper_debug_report?.value)
      return <Patch onJump={onJump} verdictId={item.plan?.nodes.find(n => n.type === 'claim_evidence_build')?.id}
        manifest={data.paper_patch_manifest.value} runs={JSON.parse(data.paper_debug_report.value).runs} />;
    if (type === 'fix_and_rerun') return <p className="case-fact">no_change · 没有再次修改或执行，rerun_metrics 无测量值。</p>;
  }
  if (item.id !== 'benchmark' || !['benchmark_adapter_preflight','benchmark_execute','benchmark_validate','framework_report'].includes(type ?? '')) return null;
  const spec = JSON.parse(data.validated_benchmark_adapter_spec?.value || '{}');
  const retries = item.events?.filter(e => e.task_id === task.ID && e.event_type === 'task_retrying') ?? [];
  return <section className="case-fact">
    {type === 'benchmark_adapter_preflight' && <>
      <b>预检发现工作区指纹变化，触发 {retries.length} 次调度重试，适配器修复 {spec.repair_attempts} 次。</b>
      {retries.map((e,i) => <p key={i}>{String(e.payload?.error)}</p>)}
    </>}
    <p>预检取 30 条中的前 8 条，不能作为独立测试集。Go 在节点 09 执行阶段按原始标签重算，节点 10 校验数据哈希、样本数和指标有限性。</p>
    <p>快照仅存预测文件路径，未保留逐行预测内容。</p>
    <details><summary>录制工件 · SHA-256</summary>
      <p>适配器代码</p><code>{spec.adapter_code_sha256}</code>
      <p>原始数据集</p><code>{spec.dataset_sha256}</code>
      <p>预测路径</p><code>{data.benchmark_predictions_path?.value}</code>
    </details>
  </section>;
}
