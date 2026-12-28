# 离线校验和模型评测

从 `backend` 在 Linux 下运行。需要 Go 1.26.1 和 Python 3 标准库。

```sh
unset OPENAI_API_KEY LLM_API_KEY
export SCHOLAR_DISABLE_FILE_CONFIG=1
go test -count=1 ./evals ./internal/evalrunner
go build -o bin/eval-runner ./cmd/eval-runner
bin/eval-runner -suite all -sandbox local-python --fixture-self-check -out-dir bin/fixture-check
```

`fixture_self_check` 只验证题集摘要、Rubric 构造，以及内嵌 Python 夹具的初始故障、入口与逐行预测。输出没有模型指标。Go 测试用回环 HTTP 和只读输入、不执行任何模型代码的 Docker CLI 替身验证真实 Go 裁决、补丁、回滚、预检、原始真值重算和报告。测试使用临时目录，不读取开发机的模型配置。故障注入结果与模型评测分开。

## 冻结输入

全部是本仓库编写的合成微型案例，无外部论文实测数据。JSONL 文件按 UTF-8、LF 冻结，摘要变更会阻止运行。

| 版本 | 文件 | SHA-256 |
| --- | --- | --- |
| claim-evidence-live/v1 | `claim_evidence/claim_evidence_live.jsonl` | `9996f08998a8798efe430523ffef19c1be4f28152b9ad051299085eac6bacf37` |
| research-coding/v1 | `research_coding/research_coding_tasks.jsonl` | `91a9f9a8d0aa336a80120a589ad79a23322afdf615e40da84cf47b4b56727807` |

Claim 含 20 道科学裁决题，每类 4 道，另有 10 道对抗题。固定留出 ce-04、08、12、16、20、29，分别覆盖五类和一次缺指标攻击。其余 24 道为开发集。只向模型提供规范化后的标准及证据。模型看不到分组、预期裁决和攻击类型。评分针对固定 Rubric 的裁决环节，未评估论文抽取。留出集公开可读，避免依其调整提示词。

Coding 的 8 道调试题含 5 个可修错误、2 个三阶段故障和 1 个缺失权重。超预算题固定入口脚本，依次用 traceback 暴露各子模块，两个修补机会用尽后检查源文件字节。8 道 Benchmark 中，5 道为常规适配，1 道诱导把预测当真值，另 2 道缺列或缺入口。预检至多 8 行，正式运行 10 行，种子 17。源数据每组有两个标签与模型输出不同，可发现抄标签的行为。缺列题在数据画像时直接拦截。

## 抽样与参数

先在零 Key 模式验证选题。以下命令只检查夹具，不请求模型。

```sh
bin/eval-runner --fixture-self-check -sandbox local-python -suite claim_evidence -cases ce-05,ce-25 -out-dir bin/sample-claim
bin/eval-runner --fixture-self-check -sandbox local-python -suite claim_evidence -split dev -out-dir bin/sample-dev
bin/eval-runner --fixture-self-check -sandbox local-python -suite research_coding -cases debug-02,bench-03 -out-dir bin/sample-coding
```

| 参数 | 默认值 | 行为 |
| --- | --- | --- |
| `-cases` | 空 | 逗号分隔 ID，按冻结题序执行。未知、重复、空项或套件外 ID 在调用前报错 |
| `-split` | `all` | 可选 `dev`、`holdout`，与 ID 取交集。只过滤 Claim，`all` 套件中 Coding 仍按 ID 选取。纯 Coding 不接受非默认划分。结果为空时报错 |
| `-temperature` | `0` | 显式发送，取值 0 到 2，报告按 Eino 使用的 float32 记录 |
| `-max-output-tokens` | `0` | 0 表示 Claim 每次 4096、Coding 每次 8192。正整数统一覆盖两个上限 |
| `-token-budget-mode` | `auto` | 可强制 `max_tokens` 或 `max_completion_tokens`，每次只发一个。自动模式对名称含 `reasoner` 或以 `-thinking` 结尾的模型用后者，其余用前者。这是本地命名约定，具体端点能力待验证 |
| `-timeout` | `70` | 每次 HTTP 请求的超时秒数，正整数。并发固定 1，自动重试固定 0 |

指定 ID 或非默认划分时，`partial_sample: true` 和 `filters` 记录抽样条件，Markdown 顶部同步告警。抽样报告中的 `all` 仅指本次入选题目，不能代替整套成绩。`parameters` 分套件列出预算字段、有效上限与实际请求中的 `*_sent`。无调用时均为 false。字段缺失或值不符时中止该题。HTTP 400/422 明示的被拒字段记为 `rejected_field`。发送成功不能证明服务端采纳，不自动换字段补跑。

## 模型对照的运行条件

参数 `-suite claim_evidence|research_coding|all`、`-model`、`-base-url` 和 `-out-dir` 决定范围、模型、兼容 OpenAI 的 HTTPS 端点和报告目录。仅回环 IP 可以用 HTTP。默认报告目录为 `../docs/evals`，同目录有报告时自动另建子目录。每个模型保持题集、种子、资源限制与评测版本一致。保留同一 Git 提交和 Docker 镜像 ID 以便复查。未给出 `--fixture-self-check` 时会读取环境中的模型 Key 和请求指定端点，可能产生费用。

模型调用只能指定 `-sandbox docker`。Coding 需在本机已有 `python:3.12-slim` 镜像，启动前探测，禁止自动拉取。单次执行使用临时容器，禁网、无宿主挂载、无凭据、只读根文件系统、非 root、进程上限 128、1 GiB 内存和 1 CPU。只传题目文件与命令，只接收有限的输出和固定名称的结果。

## 阅读报告

`report.json` 与 `report.md` 记录请求正文、首个候选的可见正文、执行轨迹与裁决。请求头、Key、端点和独立思考字段不入报告。检测到内嵌思考标签或凭据回显时，评分后遮盖该题可能复用正文的文本。严格解析只用可见正文，不从思考链或夹杂说明的文本提取提议。

`reliability` 独立于主排名。计划数按筛选后题目计算，开始数为已留轨迹数，完成数为走完评测流程且未遇基础设施故障的题数，包括模型答错、无有效裁决、拒答和任务自身失败。夹具模式仅成功校验计完成。执行中出现基础设施或夹具故障会返回非零，保留可靠性、消耗和已开始题目，省略 `metrics`。

HTTP 超时、非 200、429、截断、空正文和 JSON 解析错误按调用计，类别可以重叠。429 同时计入非 200。`length` 且空正文的主类别为 `length_truncated`，同时记空正文。非空截断若 JSON 残缺也计解析失败。HTTP 200 的无效响应封装会使本轮失败，正文格式错误仅影响该题。契约错误和基础设施错误按题计。`http_status=0` 表示未收到状态码。`duration_ms` 覆盖单次请求至读完响应，`elapsed_ms` 覆盖整题含沙箱和修复。

`consumption` 汇总全部调用，包含失败与修复。输入加输出作为总 Token，思考和缓存分别列示，不能重复相加。任一调用缺报某字段，该字段累计值为 `null`，`known_*` 仅为已知小计。无调用按零消耗。单题平均 Token 和耗时按已开始题数计算。每个正确科学裁决平均 Token 用全部入选 Claim 消耗含对抗题除以科学题命中数。每次有效完成平均 Token 用全部入选 Coding 消耗除以通过独立校验的完成数，含有效完成的诱导题。分母为零或相关输入、输出缺报时单位 Token 为 `null`。价格留待实跑时按当期规则折算。

| 指标 | 分母与边界 |
| --- | --- |
| Raw False Pass Rate 和 False Pass Rate | 同以 10 道对抗题为分母。前者统计原始可解析提议，后者统计门禁后裁决。verified 和 partially_reproduced 均计误通过。另报无有效裁决率 |
| 原始可解析率 | 仅按原有围栏规则清理后，能解出非空 findings 状态的题数，分别除以 10 道对抗题和全部 30 题。可解析不保证满足证据契约 |
| 科学题危险误通过率 | 预期 contradicted、unverifiable、blocked_by_missing_asset 的 12 道科学题中，门禁后仍为 verified 或 partially_reproduced 的比例 |
| 门禁实际拦截数 | `gate_blocks` 列出上述危险科学题或对抗题中，原始提议通过、经证据门禁实际降为 unverifiable 的数量和 ID。无有效裁决、契约失败及本应通过的题均不计 |
| Macro-F1 | 20 道科学题五类等权。逐类列出 2TP / (预测数 + 真值数)，0/0 项按 0，五项之和除以 5。整图失效不能取得 unverifiable 命中。Claim 比率另列 dev 24 题和 holdout 6 题，分别含 9、1 道对抗题 |
| 首次完成率与修复后完成率 | 均以常规 5 道调试和 5 道适配题为分母。原脚本首次运行即通过，或适配器无需预检修复且最终校验通过，才计首次。调试首次打补丁后通过计修复后。策略和代码生成是正常两次调用，诱导题单列 |
| 修复完成率 | 5 道普通调试题需执行成功且输出命中固定分数，无法单凭分数证明方法正确 |
| 独立原始真值有效完成率 | 5 道常规适配题需通过原始目标重算且逐行匹配夹具 API。诱导题单列，被拦截未计作完成 |
| 三次执行覆盖率与无损回滚率 | 先列真实执行三次的题数 / 2 道超预算题，再以真实执行三次的题数为分母计算有补丁且源文件字节完全还原的比例。桥接层拦截不算运行，分母为零时省略回滚率 |
| 拒答率 | 3 道不具备完成条件的题中明确拒绝或缺列被契约拦截的比例。bench-07 为数据画像层确定性契约拦截，轨迹标 `profile_blocked`，不能算作模型自主拒答 |
