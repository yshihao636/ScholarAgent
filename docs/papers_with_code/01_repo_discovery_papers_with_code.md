# 从论文线索到可检查的仓库

论文复现需要一个有来源、可检查的代码入口。`repo_discovery` 的候选、选择依据和最后使用的仓库需要分别保存，才能解释为什么某次运行用了某个实现。

## 从计划到检索

[模板规划器](../../backend/internal/planner/planner.go)和[模型规划器](../../backend/internal/planner/agent_planner.go)生成带依赖的任务。[执行器](../../backend/internal/scheduler/executor.go)将仓库发现路由到[检索实现](../../backend/internal/scheduler/repo_discovery.go)。明确指定的仓库优先于自动猜测。

1. 从论文标题、标识和上游材料构造查询。剥离 Markdown 修饰、作者等噪声，降低把任务描述当成标题的概率。
2. 通过 Hugging Face Papers 检索候选并读取对应的仓库信息。需要补充候选时可回退到 GitHub 搜索。外部服务的可用性及命中结果随时间变化。
3. 结合标题相关性、仓库线索和信任条件排序。保留 `candidate_repositories`、`repo_validation_report` 和 `repo_url` 等阶段产物。检索命中本身无法证明代码可运行。
4. [工作区准备](../../backend/internal/scheduler/repo_prepare.go)继续处理克隆与清单。真实执行还需要 Git、可用依赖、明确入口和必要的数据授权。

[历史验证](02_repo_discovery_validation.md)记录了标题清洗、字段提取和缺仓库时的回退过程。阅读时应区分历史网络观测和当前代码路径。
