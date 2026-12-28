# 本地启动与隔离自检

以下命令从仓库根目录执行，使用 Linux 或 WSL2。源码开发需要 Git、Go 1.26.1 或兼容版本、Node.js 22（建议 22.13 以上）、npm、Python 3 和 Make。完整执行还需要 Docker 与 Compose，以及获准使用的模型端点。初次安装依赖、镜像构建、查找论文仓库与真实模型调用可能需要网络。

## 可信本机的完整 Compose

构建需要 BuildKit 和可用的官方镜像及软件包下载通道。Go 构建器和后端运行环境均基于 Debian Trixie。构建时由 APT 校验并安装 Git，无需预置归档包。前端使用 Node.js 22 与锁文件，PDF 字符映射随构建产物提供。源码编译步骤禁用网络。

```sh
test -e backend.env || cp backend.env.example backend.env
```

从[示例配置](../backend.env.example)创建私有配置。完整服务初始化时需要非空、非占位的模型配置。按同一服务填写 `OPENAI_BASE_URL`、`OPENAI_MODEL_NAME` 和 `OPENAI_API_KEY`。不提供默认可用密钥。切勿提交本地配置或将完整解析结果粘贴到日志。

**沙箱令牌优先级**　完整 Compose 的 backend 和 docker-sandbox 都用 `environment` 从同一个 `SANDBOX_API_TOKEN` 插值。优先读取当前 shell，其次为根目录 `.env`，未设置或解析为空时使用 Compose 文件中的本地开发默认值。backend 的 `env_file` 仅向该容器注入变量，显式 `environment` 会覆盖同名项。只改 `backend.env` 里的令牌不会改变这两个容器的有效令牌。建议在 shell 或 `.env` 统一设置私有值。直接启动进程则应给两个进程相同的值。

```sh
docker compose config --quiet
docker compose up --build
```

| 服务 | 回环入口 | 检查方法 |
|---|---|---|
| 前端 | [127.0.0.1:5173](http://127.0.0.1:5173) | 打开工作台，Nginx 转发同源 API |
| 后端 | `127.0.0.1:8080` | `curl -fsS http://127.0.0.1:8080/api/health` |
| 沙箱 | `127.0.0.1:8082` | `curl -fsS http://127.0.0.1:8082/api/v1/health` |

Compose 使用卷保存计划和上传文件。沙箱持有 Docker socket，且与后端共享宿主临时目录。只在可信、隔离的本机使用，避免将端口转发到公网。宿主需允许挂载，并预置所需实验镜像、数据和权重。冷构建还需要 Go 工具链、模块、npm 依赖与 Debian 软件包来源可用。`docker compose down` 停止服务并保留命名卷。

## 源码开发

在三个终端分别运行以下命令。Unix 服务脚本会读取根目录 `backend.env`，只加载可信文件。直接开发进程可能监听所有接口，请在隔离网络内使用。Vite 开发模式默认通过当前主机的 8080 端口请求 API。

```sh
make run-sandbox
make run-backend
cd frontend && npm ci && npm run dev -- --host 127.0.0.1
```

后端加载器从工作目录逐级查找 `config/config.toml`、`config/config-template.toml`。同层先选前者。`OPENAI_*` 环境变量优先于对应 `LLM_*` 变量和文件，密钥会跳过占位值。`SCHOLAR_DISABLE_FILE_CONFIG=1` 禁止读取文件。启动脚本还会单独检查 `OPENAI_API_KEY`。

## 单二进制与阅读示例

```sh
(cd frontend && npm ci)
make package
```

在已配置模型环境的终端运行 `APP_ADDR=127.0.0.1:8080 backend/bin/scholar-agent`。程序托管内嵌页面，未指定 `SANDBOX_URL` 时启动回环沙箱。打开 [工作台](http://127.0.0.1:8080)，点击“示例 PDF”。如只验证阅读功能，可在该进程中使用非凭据测试字符串并把模型地址指定为不提供服务的回环端口。此时只操作阅读器和草稿，不发送消息。文件阅读与划词本身无需在线请求。

## 只读与无 Key 校验

```sh
unset OPENAI_API_KEY LLM_API_KEY DEMO_MODE UPDATE_CLAIM_EVIDENCE_GOLDEN SCHOLAR_TEST_EVAL_DOCKER
export SCHOLAR_DISABLE_FILE_CONFIG=1 GOFLAGS=-buildvcs=false
export GOPROXY=off npm_config_offline=true
(cd frontend && npm ci --offline --no-audit --no-fund && npm run lint && npm test && npm run build)
(cd backend && go test -count=1 ./... && go vet ./...)
(cd docker-sandbox && go test -count=1 ./... && go vet ./...)
(cd backend && go run ./cmd/eval-runner --fixture-self-check -sandbox local-python -suite all -out-dir "$(mktemp -d)")
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s examples/paper-reproduction -p 'test_*.py'
make package && python3 deploy/public-demo/smoke.py
```

需要已缓存的依赖、独立构建目录及空闲回环端口 18086。冒烟脚本验证只读模式的三个案例、静态资源和拒绝行为。公网部署使用[专用只读配置](../deploy/public-demo/README.md)。无 Key 时可浏览案例，问答和规划返回 503。
