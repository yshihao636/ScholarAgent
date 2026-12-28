FROM golang:1.26.1-trixie AS builder

WORKDIR /app
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN --network=none go build -o bin/api cmd/api/main.go

# 使用轻量级镜像运行
FROM debian:trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=builder /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=builder /app/bin/api .

# 暴露端口
EXPOSE 8080

# 运行服务
CMD ["./api"]
