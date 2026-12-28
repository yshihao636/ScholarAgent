# 从界面定位到实现

以下路径相对仓库根目录。建议先看入口，再沿一次请求找到状态更新和验收依据。

| 关注点 | 入口与职责 |
|---|---|
| 页面装配 | [frontend/src/main.tsx](../frontend/src/main.tsx) 挂载 [src/app/ScholarApp.tsx](../frontend/src/app/ScholarApp.tsx)，先确定运行形态 |
| 本地交互 | [LocalWorkspace](../frontend/src/app/components/LocalWorkspace.tsx) 连接会话与[阅读器](../frontend/src/features/pdf-viewer/PdfPanel.tsx)，[划词流程](../frontend/src/app/hooks/usePdfAssistFlow.ts)只准备提示和日志 |
| 计划视图 | [运行时状态](../frontend/src/app/hooks/useScholarRuntime.ts)、[流程图](../frontend/src/features/plan-graph/)、[节点面板](../frontend/src/features/execution/)、[证据图](../frontend/src/features/claim-evidence/) |
| 协议 | [数据类型](../frontend/src/contracts/) 与 [HTTP、SSE 客户端](../frontend/src/services/api/) |
| 服务入口 | [独立 API](../backend/cmd/api/)、[内嵌页面的应用](../backend/cmd/app/)、[批量评测](../backend/cmd/eval-runner/) |
| 后端控制面 | [路由与审批](../backend/internal/api/)、[计划生成](../backend/internal/planner/)、[数据模型](../backend/internal/models/)、[状态存储](../backend/internal/store/)、[事件](../backend/internal/events/) |
| 执行面 | [调度器](../backend/internal/scheduler/)、[Agent 与验收逻辑](../backend/internal/agent/)、[沙箱客户端](../backend/internal/sandbox/)、[内置沙箱](../backend/internal/sandboxserver/)、[独立服务](../docker-sandbox/) |
| 案例和评测 | [只读快照](../backend/internal/demo/)、[题集与自检](../backend/evals/)、[评测实现](../backend/internal/evalrunner/)、[固定证据图](../test/claim-evidence/) |

[Makefile](../Makefile) 组织构建与开发命令。[完整 Compose](../docker-compose.yml) 分别使用三个子目录为构建上下文。[只读镜像](../deploy/public-demo/Dockerfile.demo) 从仓库根目录构建，使用独立白名单。`backend/webui/dist/placeholder.txt` 使未构建页面时的 Go 嵌入路径依然存在，打包阶段再填入前端产物。
