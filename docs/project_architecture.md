# ScholarAgent 系统架构

![ScholarAgent 架构图](../ArchitectureDiagram.png)

## 请求、计划和运行

本地工作台从 `GET /api/demo/bootstrap` 确定运行形态。普通问题可走 `/api/chat`，研究任务进入 `/api/plan`。后端用规则解析意图及约束，再交给 Planner。独立意图分类器的历史实验不代表在线调用链。

控制面用 PlanGraph 描述节点、依赖和治理信息。Planner 检查拓扑、类型和参数，把论文解析、Rubric 冻结、仓库发现、实验准备和证据汇合组织成 DAG。明确完整复现的请求需要人工审批。预算包含尝试次数与计划时长，ToT 另外按候选类别、数量、总时长和 GPU 时间选择消融。纯调研不启动实验。详见[预算与附件](tot_ablation_and_uploads.md)。

Scheduler 读取可运行节点，将任务分派给相应 Agent。执行面负责准备工作区、处理依赖、调用 Docker 沙箱并回传产物。仓库发现可查询 Hugging Face Papers，必要时回退到 GitHub 搜索。下载和真实模型调用均有外部依赖。沙箱服务默认使用原生 Docker，只有显式启用且配置地址后才尝试备用引擎。

## 数据与恢复

- 节点以 Artifact 传递上游结果。论文路径保留解析结果、仓库清单、运行指标、对照报告和证据图。结构化产物与日志分别呈现。
- 本地模式可通过 `PLAN_STORE_PATH` 启用文件存储。服务恢复时检查中断计划，重置旧租约并重新排队。任务提交结果时需匹配当前执行身份，已取消或旧尝试的迟到结果不能覆盖新状态。事件通过 SSE 推送，也可按计划查询历史。恢复计划状态无法保证外部进程或 GPU 状态仍然存在。
- 依赖安装失败时，Coder 读取 pip 日志，尝试结构化 ReAct 修复。没有有效变化时回到规则处理，重试受次数限制。恢复安装不代表实验已经完成。
- Research Coding Harness 把补丁、预检和正式运行分开。调试受轮数和路径限制，超预算后恢复受控文件。Benchmark 读取原始标签，按样本匹配预测，独立计算指标。
- 主张裁决在运行前冻结分层 Rubric。模型只能提出准则级判定，Go 校验 ID、完整性、状态和证据可用性。模型不可用或提议破坏契约时可以整图降级。运行、解释和结论各自保留来源。

## 三种运行边界

| 入口 | 组件和限制 |
|---|---|
| 完整 Compose | Nginx、Go API、独立沙箱。宿主端口只绑定回环。沙箱挂载 Docker socket 和临时目录，仅面向可信本地使用 |
| 单二进制 | `backend/cmd/app` 内嵌前端。完整模式可启动进程内回环沙箱，也可显式指定外部沙箱 |
| 公网只读 | `DEMO_MODE=public_readonly` 在路由初始化时分流。仅托管页面、快照、受限问答与规划等接口，不启动调度器或沙箱。审批不触发执行，执行、上传与 PDF 代理不可用 |

前端通过 `src/app/ScholarApp.tsx` 选择工作区。只读案例按需加载并在浏览器回放。本地阅读器采用 `pdfjs-dist` 3.11.174，worker 随包发布。页面用 Canvas 渲染，文本层提供选区。阅读本地文件使用临时对象 URL，换文档或关闭后释放。划词与翻译操作生成可编辑提示，提交仍由用户决定。

## 独立批量评测

`backend/cmd/eval-runner` 从冻结合成题集读取案例，复用裁决和科研编程约束，单独生成报告。自检使用本地 Python 验证夹具，模型批次使用独立端点和隔离沙箱，二者都不经工作台在线会话。历史摘要随只读案例嵌入。详见[评测口径](../backend/evals/README.md)和[历史报告](evals/2026-12-25_step2a_model_eval.md)。

[代码地图](project_structure_frontend_backend.md) · [运行时治理](agent_runtime_p0_p1.md) · [公开模式](../deploy/public-demo/README.md)
