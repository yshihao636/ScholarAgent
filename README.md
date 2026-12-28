# ScholarAgent

**[打开在线只读 Demo](https://scholar.velox26.eu.cc)**　·　[使用手册](docs/user_manual.md)　·　[本地启动](docs/local_startup_guide.md)　·　[产品设计](docs/product_design.md)

ScholarAgent 把论文复现和自有数据评测拆成可查看、可审批的任务。打开 Attention 案例，点进证据图，就能区分哪些结构跑过、哪些指标仍缺数据。

**推荐面试官 2 分钟体验路径**：1）打开 [公网只读 Demo](https://scholar.velox26.eu.cc/)（首屏顶部 4 入口直达预算 5 选 2 / 证据图 / 模型 Eval / 审批示例） → 2）阅读 [产品设计与案例复盘](docs/product_design.md) → 3）查验 [六模型历史评测](docs/evals/2026-12-25_step2a_model_eval.md)。

> 本人主导产品设计与评测体系搭建（借助 AI Coding 工具完成工程落地）。本项目于 `2026.10 – 2026.12` 在本地持续迭代（含 10 月意图分类评测、11 月消融实验与 12 月六模型评测记录），`2026.12` 清理本地密钥配置与过程缓存后整理为公开演示版统一上传，因此本仓库提交历史自公开发布快照起算。

![Attention 案例工作台与证据图](docs/assets/step2b6-attention.png)

| 形态 | 可以做什么 | 结果来自哪里 |
|---|---|---|
| 本地完整执行 | 读 PDF、上传材料、检查计划、审批并运行、重试失败节点 | 本机 Go 服务、模型和 Docker 沙箱。阅读示例不调用模型 |
| 公网只读展示 | 浏览三个案例、回放事件、对照模型原文和核查注记，支持模型评测对比（46 题 6 模型，门禁前后切换） | 冻结快照。按配置开放问答和规划，审批仅记录决定，不能执行或上传 |
| 离线批量评测 | 同题比较主张裁决和科研编程，也可单独自检夹具 | 独立的 `eval-runner`。真实模型批次需要端点和授权，无 Key 自检只验证输入与执行条件 |

## 产品架构

![控制面、执行面与阶段产物](ArchitectureDiagram.png)

控制面负责把目标转成有向无环图（DAG），检查依赖、预算与审批状态。执行面在工作区和沙箱中运行任务。两者用 **Artifact** 传递解析结果、代码差异、指标和裁决依据。模型提出建议，确定性代码约束允许的状态、引用和分数。点击节点可以从结论回到具体的运行记录。

## 四个关键决策

1. **让多 Agent 协作可追溯。** 每个节点有输入、输出和事件。保留模型生成原文，单独展示运行记录与案例核查注记，读者能看到错误发生在哪里。
2. **先决定要花多少资源。** 明确要求完整复现时，计划进入人工审批。受限 ToT 按组数、时长与 GPU 预算筛选消融。纯调研免执行，必要资产缺失时明确标记。
3. **分别验收执行与主张。** 程序退出成功只说明运行结束。论文路径先冻结分层 Rubric，再由证据门禁把论文主张、独立判定准则和运行证据连成三泳道图。自有数据路径由 Research Coding Harness 预检适配器，调试超预算时回滚，Go 按原始标签逐样本独立重算。
4. **用同一套约束比较模型。** 2026 年 12 月 25 日的[历史配对评测](docs/evals/2026-12-25_step2a_model_eval.md)覆盖 46 道合成题，Claim 30 × 4、Coding 16 × 3，合计 168 个组合、6 款不同模型。10 道对抗题中 `qwen-plus` 与 `qwen-flash` 共 4 次误判通过均被拦截（2/10→0/10）。

| 单位有效成本 | 模型与历史估算（元） | 如何解读 |
|---|---|---|
| 每次正确科学裁决 | qwen-flash 0.000541、qwen-plus 0.001780、qwen4-max 0.034991 | 前两者分别约为后者的 1/65、1/20 |
| 每次有效编程完成 | qwen-plus 0.002607、kimi-k2.7-code 0.068629 | 前者约为后者的 1/26 |

价格按当次公开原价和 Token 估算，计入失败及修复消耗。单次小样本观测仅供选型参考，无法代表当前报价、实际账单或在线复现成功率。批量评测独立于在线主链，本地夹具自检不产生新的模型成绩。

## 三条真实案例

| 案例 | 推荐路径 | 能确认的边界 |
|---|---|---|
| [Attention 消融](backend/internal/demo/fixtures/attention.json) | 预算筛选 → 结构消融 → 证据图 | 5 选 2，移除缩放后注意力熵下降 21.43%。缺 WMT14 资产，无法核验 BLEU，不外推到完整训练 |
| [温度校准调试](backend/internal/demo/fixtures/debug.json) | 首次失败 → 补丁 → 重跑 → 逐项裁决 | 真实 KeyError 经单轮修复跑通。8 项主张中录制时 2 项通过、1 项矛盾、5 项不可验证；人工复核指出 2 项通过仍缺实验条件独立证明，界面已修正展示并保留对照 |
| [CSV Benchmark](backend/internal/demo/fixtures/benchmark.json) | 数据画像 → 预检 → 正式运行 → 独立重算 | 30 条样本，先取子集预检，再运行全组。Go 重算 Accuracy 和 Macro-F1 均约 0.8667 |

![温度校准的故障与修复](docs/assets/step2b6-debug.png)

![逐样本预测与独立重算](docs/assets/step2b6-benchmark-full.png)

[查看移动端工作台](docs/assets/step2b6-mobile.png)

## 快速开始

首次构建需要 BuildKit 和网络连接，以获取基础镜像与构建依赖。在项目根目录操作。完整 Compose 挂载 Docker socket 和临时工作区，仅限可信本地运行。三项端口都绑定 `127.0.0.1`。公网展示请使用[只读模式](deploy/public-demo/README.md)。

```sh
test -e backend.env || cp backend.env.example backend.env
# 按启动指南配置模型，并在 shell 或项目 .env 统一设置沙箱令牌
docker compose config --quiet
docker compose up --build
```

打开本地工作台 `http://127.0.0.1:5173`。本地开发可在配置后分别运行 `make run-sandbox`、`make run-backend` 和 `cd frontend && npm ci && npm run dev -- --host 127.0.0.1`。仅阅读示例可按[启动指南](docs/local_startup_guide.md)运行单二进制。

## 常用 API

<details>
<summary>展开常用 API 清单</summary>

| 方法与路径 | 用途 |
|---|---|
| `GET /api/demo/bootstrap`、`GET /api/demo/cases/:id` | 获取运行形态和只读案例详情 |
| `POST /api/chat`、`POST /api/plan` | 问答与生成计划，受模型配置和模式限制 |
| `GET /api/plans/:id`、`POST /api/plans/:id/approve` | 查看计划、记录审批 |
| `POST /api/uploads`、`POST /api/plans/:id/execute` | 本地上传和执行 |
| `GET /api/plans/:id/stream`、`GET /api/plans/:id/events` | SSE 进度与历史事件 |
| `POST /api/plans/:id/cancel`、`POST /api/plans/:id/tasks/:taskId/retry` | 取消计划与本地重试 |

</details>

## 阅读路线

1. **产品入口**　[使用手册](docs/user_manual.md) · [启动指南](docs/local_startup_guide.md)
2. **产品与技术设计**　[产品复盘](docs/product_design.md) · [系统架构](docs/project_architecture.md) · [代码地图](docs/project_structure_frontend_backend.md)
3. **实验与评测证据**　[题集与口径](backend/evals/README.md) · [六模型报告](docs/evals/2026-12-25_step2a_model_eval.md) · [证据图样例](test/claim-evidence/README.md)

[全部文档](docs/README.md) · [MIT 许可](LICENSE) · [第三方说明](THIRD_PARTY_NOTICES.md)
