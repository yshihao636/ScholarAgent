import type { ReplayView } from '../../contracts/replay';
import { Ablation, CpuResults, type Run } from './RecordedArtifacts';

// Artifact previews may be cut off in the middle of a JSON token.
function parse(raw?: string) {
  if (!raw) return;
  try { return JSON.parse(raw); } catch { return; }
}

export function Preflight({ replay, id, raw }: { replay: ReplayView; id: string; raw: string }) {
  const retries = replay.retries[id] ?? [];
  const attempts = parse(raw)?.attempts;
  return <section className="case-fact">
    <b>{retries.length} 次调度自动重试{Array.isArray(attempts) &&
      ' · ' + attempts.filter(a => a.repaired).length + ' 次适配器修复'}</b>
    {retries.map((error, i) => <p key={i}>{error}</p>)}
  </section>;
}

interface ReplayFactsProps {
  type?: string;
  raw: string;
  report: string;
  manifest?: string;
}

export function ReplayFacts({ type, raw, report, manifest }: ReplayFactsProps) {
  const data = parse(raw);
  if (type === 'ablation_design' && Array.isArray(data?.candidates) && Array.isArray(data?.selected))
    return <Ablation data={data} />;
  if (type !== 'paper_code_execute' || !Array.isArray(data?.runs) || !Array.isArray(data?.patches)) return null;
  const runs: Run[] = data.runs;
  if (!data.patches.length) return <CpuResults runs={runs} />;

  const patch = data.patches[0];
  const preview = parse(manifest)?.[0];
  const diff: string = !preview?.diff_truncated && typeof preview?.diff === 'string' && preview.diff
    ? preview.diff : report.match(/```diff\r?\n([\s\S]*?)\r?\n```/)?.[1] ?? '';
  return <section className="case-fact">
    <b>{runs.length} 次运行 · {data.patches.length} 次补丁 · {patch.path}</b>
    <p className="font-mono text-rose-800">{runs[0]?.stderr_preview?.trim().split('\n').at(-1)}</p>
    {diff && <pre className="whitespace-pre-wrap">{diff.split('\n').filter(line => /^[+-]\s+[^#\s]/.test(line)).join('\n')}</pre>}
    <b>源码指纹 · 运行前 → 运行后</b>
    {runs.map(run => <p key={run.run}>
      第 {run.run} 次 · 退出码 {run.exit_code} · <span className="font-mono">
        {run.source_fingerprint_before.slice(0, 10)} → {run.source_fingerprint_after.slice(0, 10)}
      </span>
    </p>)}
    <p>单文件 · {patch.before_sha256.slice(0, 10)} → {patch.after_sha256.slice(0, 10)}</p>
    <details><summary>诊断与补丁 Diff</summary>
      <p>{data.diagnosis}</p>
      {diff ? <pre>{diff}</pre> : <p>补丁预览不完整，请展开已到达的报告。</p>}
    </details>
  </section>;
}
