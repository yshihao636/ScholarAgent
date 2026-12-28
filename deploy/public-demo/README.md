# 公开只读模式

默认模式（DEMO_MODE 留空）保留本地完整功能。公开镜像只运行一个 Go 进程，托管页面、案例目录、问答与计划。它不启动沙箱和调度器，不接收上传。审批只记录决定。首屏按需加载 Attention 快照，三个案例均在浏览器回放。评测抽屉单列 46 题合成集实测结果。

模型字段默认留空。仅在获得授权并核实端点、模型和费用限制后按需配置。

## 本机验收

在项目根目录内，用 Linux 环境隔离模型配置。单二进制冒烟脚本只启动临时回环服务，检查响应码和静态文件，不跟随重定向。

```sh
unset OPENAI_API_KEY LLM_API_KEY
export SCHOLAR_DISABLE_FILE_CONFIG=1
(cd frontend && npm ci && npm run lint && npm test)
make package
python3 deploy/public-demo/smoke.py
docker compose -f deploy/public-demo/docker-compose.demo.yml config --quiet
docker build -f deploy/public-demo/Dockerfile.demo .
```

如需测镜像，用构建输出的镜像 ID 替换下列变量。端口只绑定回环，测试后停止该临时容器。

```sh
cid=$(docker run -d --rm --read-only --cap-drop ALL --security-opt no-new-privileges:true \
  --memory=512m --memory-swap=512m -p 127.0.0.1:18087:8080 "$IMAGE_ID")
python3 deploy/public-demo/smoke.py 18087
docker inspect --format '{{.State.Health.Status}} {{.State.OOMKilled}} {{.Config.User}}' "$cid"
docker stats --no-stream "$cid"
docker stop "$cid"
```

## 上线前单独确认

1. 在供应商侧设置每日消费硬顶，确认获准开放模型。Compose 默认从运行环境取值，验收时保持空 Key。正式配置参考 `demo.env.example`，敏感值放在仓库外。显式核对 OPENAI_BASE_URL、OPENAI_MODEL_NAME 和 OPENAI_API_KEY 属于同一服务。仅凭空 Key 即可启动展示层，实时请求返回 503。
2. 公开模式忽略本地配置文件、PLAN_STORE_PATH、SANDBOX_URL 与 API_AUTH_TOKEN。需要限制访问时配置 DEMO_ACCESS_CODE。DEMO_COOKIE_SECRET 使用至少 32 字节强随机值，留空时每次重启重新生成。健康检查和公开案例目录始终可访问。
3. 用 Caddy 在同一主机终止 TLS，保留 Host。按后端实际观察到的直连反代地址设置 TRUSTED_PROXIES（逗号分隔的 IP 或 CIDR，默认不信任）。反代须重写转发头，应用端口仅允许反代访问。同源无需 CORS 配置，跨源仅填写明确的 CORS_ALLOWED_ORIGINS。浏览器写请求须带 Origin 和 JSON Content-Type。
4. 进程内保留最近 128 份计划。UTC 每日调用上限 DEMO_DAILY_QUOTA 默认 200，规划与问答共享，失败也计次。并发上限 4，超时 45 秒，每次最多 3072 个输出 token。IP 窗口内规划与问答合计每分钟 10 次，解锁每分钟 5 次。重启会丢失计划并清空配额，不能据此保证费用上限。
5. 核对单副本、非 root、512 MiB 容器限制、无 Docker 挂载和健康探针。日志仅标准输出，交由宿主轮转。验证 HTTPS 同源解锁、未授权响应和执行拦截。基础冒烟未覆盖真实流量的内存峰值。
