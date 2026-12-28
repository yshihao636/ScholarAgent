# ScholarAgent 文档导航

## 一 · 从使用场景出发

[产品入口](../README.md) · [使用手册](user_manual.md) · [本地启动](local_startup_guide.md) · [公网只读模式](../deploy/public-demo/README.md) · [运行示例](../examples/README.md)

首次使用建议先回放一次温度校准调试，再打开本地示例 PDF，检查划词如何进入对话。

## 二 · 理解产品和技术选择

| 问题 | 阅读材料 |
|---|---|
| 为什么要分别展示模型解释与运行记录 | [产品设计与案例复盘](product_design.md) |
| 一个请求经过哪些组件 | [系统架构](project_architecture.md) · [代码地图](project_structure_frontend_backend.md) |
| 谁能执行，失败后怎么处理 | [运行时治理](agent_runtime_p0_p1.md) · [预算与附件](tot_ablation_and_uploads.md) |
| 如何从论文定位实验仓库 | [仓库发现机制](papers_with_code/01_repo_discovery_papers_with_code.md) |
| 如何验收一次实验 | [主张与证据图](claim_evidence_graph.md) · [科研编程与独立重算](research_coding_agent.md) |

## 三 · 检查实验与评测证据

- [六模型历史评测](evals/2026-12-25_step2a_model_eval.md)与[冻结题集、自检和评分口径](../backend/evals/README.md)
- [固定证据图与示例截图](../test/claim-evidence/README.md)和[Attention 示例](../examples/paper-reproduction/README.md)
- 2026 年 11 月的独立记录包括[真实仓库冒烟](experiments/2026-11-07_attention_repo_smoke.md)、[原生 DAG 消融](experiments/2026-11-07_attention_project_native_ablation.md)、[轻量前向](experiments/2026-11-07_attention_light_ablation.md)及[独立 GPU 实验](experiments/2026-11-07_attention_gpu_ablation.md)。各自实验配置与只读案例不同。
- [仓库发现的三轮验证](papers_with_code/02_repo_discovery_validation.md) · [独立意图分类器实验](intent/benchmarks/2026-10-22_intent_eval_report.md) · [分类器设计背景](intent/01_llm_intent_parallel_redis.md)
