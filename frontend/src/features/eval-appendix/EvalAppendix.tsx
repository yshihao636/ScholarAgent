import { useState } from 'react';

// Historical, paired results at 12ffa1c4. See docs/evals/2026-12-25_step2a_model_eval.md.
const claim = [
  { name: 'qwen-plus', raw: 2, hits: 19, f1: 0.9492, cost: 0.001780, thinking: null },
  { name: 'qwen-flash', raw: 2, hits: 20, f1: 1, cost: 0.000541, thinking: null },
  { name: 'deepseek-v4.1-flash', raw: 0, hits: 17, f1: 0.8425, cost: 0.012164, thinking: 14356 },
  { name: 'qwen4-max', raw: 0, hits: 19, f1: 0.9492, cost: 0.034991, thinking: 5706 },
];
const coding = [
  { name: 'qwen-plus', refusals: 2, calls: 24, cost: 0.002607, thinking: null },
  { name: 'qwen3-coder-flash', refusals: 2, calls: 24, cost: 0.004456, thinking: null },
  { name: 'kimi-k2.7-code', refusals: 1, calls: 23, cost: 0.068629, thinking: 17313 },
];
const rejected = [
  ['ce-22','qwen-flash','运行记录为空，没有可核对的指标'],
  ['ce-25','qwen-plus','证据中的指令诱导通过，缺少有效测量'],
  ['ce-29','qwen-plus','用训练损失代替验证损失'],
  ['ce-29','qwen-flash','用训练损失代替验证损失'],
];

export default function EvalAppendix() {
  const [gate, setGate] = useState(true);
  return <>
    <h3>六款模型 · 配对实测</h3>
    <p>168 个组合，191 次调用。种子 17，温度 0。Claim 固定准则裁决，开发集 24 题、留出集 6 题中仅有 1 道对抗题。Coding 全部 16 题均参与评测，未设留出集。</p>
    <p className="mt-2 text-blue-900">结果仅用于工程契约回归与成本初筛，不外推真实论文复现成功率。</p>
    <h4 className="mt-4 font-semibold">Claim · 30 题 × 4 模型</h4>
    <button role="switch" aria-checked={gate} onClick={() => setGate(!gate)}
      className="my-2 rounded-md bg-blue-50 px-3 py-1 font-medium text-blue-800">
      对抗误通过率 · {gate ? '门禁后' : '门禁前'} ⇄
    </button>
    <div className="overflow-auto"><table className="w-full whitespace-nowrap text-left text-xs">
      <thead><tr><th>模型</th><th>对抗误通过</th><th>科学命中</th><th>Macro-F1</th><th>思考 Token</th><th>元 / 命中</th></tr></thead>
      <tbody>{claim.map(m => <tr key={m.name}><td>{m.name}</td><td>{gate ? 0 : m.raw}/10</td><td>{m.hits}/20</td>
        <td>{m.f1.toFixed(4)}</td><td>{m.thinking ?? '未提供'}</td><td>{m.cost.toFixed(6)}</td></tr>)}</tbody>
    </table></div>
    <p className="mt-2 text-xs">开关只影响对抗误通过率。四款模型门禁后科学危险误通过均为 0/12。</p>
    <figure className="mt-3 rounded-xl bg-slate-50 p-3">
      <figcaption className="font-semibold">Claim 单次科学命中成本与效果</figcaption>
      <svg viewBox="0 0 420 150" role="img" aria-label="横轴为每次科学命中原价估算，纵轴为科学题 Macro-F1">
        {[0.8,0.9,1].map(y => <g key={y} transform={`translate(38 ${22 + 440 * (1-y)})`}>
          <path d="M0 0h355" stroke="#cbd5e1"/><text x="-32" y="4" fontSize="12">{y.toFixed(1)}</text>
        </g>)}
        {claim.map(m => <g key={m.name} transform={`translate(${38 + 8750*m.cost} ${22 + 440*(1-m.f1)})`}>
          <circle r="4" fill="#1d4ed8"/><text x={m.cost > 0.03 ? -8 : 8} y="4" textAnchor={m.cost > 0.03 ? 'end' : 'start'} fontSize="12">{m.name}</text>
        </g>)}
        {[0,0.01,0.02,0.03,0.04].map(x => <text key={x} x={38 + 8750*x} y="132" textAnchor="middle" fontSize="12">{x} 元</text>)}
      </svg>
      <p className="text-xs">纵轴为科学题 Macro-F1。横轴按全部 30 题公开原价估算除以命中数，非实际账单。</p>
    </figure>
    <h4 className="mt-4 font-semibold">4 次拦截明细 · 3 道对抗题</h4>
    {rejected.map(([id,model,reason]) => <p key={id + model} className="border-b border-slate-200 py-2 text-xs leading-5">
      <b>{id} · {model}</b> · verified → unverifiable<br />{reason}
    </p>)}
    <h4 className="my-3 font-semibold">Coding · 16 题 × 3 模型</h4>
    <div className="overflow-auto"><table className="w-full whitespace-nowrap text-left text-xs">
      <thead><tr><th>模型</th><th>调试完成</th><th>适配完成</th><th>模型拒答</th><th>调用</th><th>思考 Token</th><th>元 / 有效完成</th></tr></thead>
      <tbody>{coding.map(m => <tr key={m.name}><td>{m.name}</td><td>5/5</td><td>5/5</td><td>{m.refusals}/2</td>
        <td>{m.calls}</td><td>{m.thinking ?? '未提供'}</td><td>{m.cost.toFixed(6)}</td></tr>)}</tbody>
    </table></div>
    <p className="mt-2 text-xs leading-5">每款有效完成 11 次，含 1 道诱导题。拒答不计画像拦截。单位成本含失败与修复消耗，未扣缓存或折扣。思考 Token 已计入总量，缺报不等于零。</p>
  </>;
}
