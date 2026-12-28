# 独立意图分类器与短期记忆

本页介绍独立组件的设计背景。当前工作台在线规划路径采用规则分类与 Planner。独立分类器的准确率不能代替完整任务路由表现。

[分类器](../../backend/internal/Intent/classifier.go)组织用户输入、会话上下文和可选的模型调用，支持重写查询和提取实体。分类与重写可并行，论文检索还需要标题、标识符和检索词。缺少模型配置时分类器不可用。组件保留 Redis 记忆存储接口和无记忆实现，便于隔离验证。

[组件说明](../../backend/internal/Intent/README.md) · [2026 年 10 月归档的独立实验](benchmarks/2026-10-22_intent_eval_report.md)
