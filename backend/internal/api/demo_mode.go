package api

import (
	"bytes"
	"crypto/sha256"
	"crypto/subtle"
	"fmt"
	"log"
	"net"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"scholar-agent-backend/internal/demo"
	"scholar-agent-backend/internal/planner"
	"scholar-agent-backend/internal/store"

	"github.com/cloudwego/eino/schema"
	"github.com/gin-gonic/gin"
)

var buildCommitSHA = "unknown"

func setupDemo(r *gin.Engine, trusted []*net.IPNet) {
	log.Print("WARNING public_readonly: APIAuthMiddleware disabled; execution routes blocked")
	registerDemo(r, newGuard(trusted), publicModel())
}

func registerDemo(r *gin.Engine, g *demoGuard, meter *MeteredChatModel) {
	r.Use(g.corsAndLimit)
	api := r.Group("/api")
	api.GET("/health", func(c *gin.Context) {
		c.JSON(200, gin.H{"ok": true, "demo_mode": "public_readonly", "build_sha": buildCommitSHA})
	})
	for _, path := range []string{"/execute", "/uploads", "/plans/:id/execute", "/plans/:id/tasks/:taskId/retry", "/plans/:id/tasks/:taskId/reassign"} {
		api.POST(path, blocked)
	}
	api.GET("/pdf-proxy", blocked)
	api.GET("/uploads/:id/content", blocked)
	// The embedded bytes are identical for every visitor, including locked sessions.
	tags := make(map[string]string, len(demo.Cases))
	for _, item := range demo.Cases {
		raw, _ := demo.Snapshot(item.ID)
		tags[item.ID] = fmt.Sprintf(`"%x"`, sha256.Sum256(raw))
	}
	api.GET("/demo/cases/:id", func(c *gin.Context) {
		id := c.Param("id")
		raw, ok := demo.Snapshot(id)
		if !ok {
			c.JSON(404, gin.H{"error": "案例不存在"})
			return
		}
		c.Header("Cache-Control", "public, max-age=3600")
		c.Header("ETag", tags[id])
		c.Header("Vary", "Accept-Encoding")
		c.Header("Content-Type", "application/json; charset=utf-8")
		http.ServeContent(c.Writer, c.Request, id+".json", time.Time{}, bytes.NewReader(raw))
	})
	api.Use(g.protect)
	api.GET("/demo/bootstrap", func(c *gin.Context) {
		c.JSON(200, gin.H{
			"demo_mode":        "public_readonly",
			"live_llm_enabled": meter != nil,
			"access_required":  g.code != "",
			"unlocked":         c.GetBool("unlocked"),
			"cases":            demo.Cases,
			"eval_summary":     demo.Summary,
		})
	})
	api.POST("/demo/unlock", func(c *gin.Context) {
		if !g.allow("unlock:"+c.ClientIP(), 5) {
			limited(c)
			return
		}
		var req struct {
			Code string `json:"code"`
		}
		if c.ShouldBindJSON(&req) != nil || subtle.ConstantTimeCompare([]byte(req.Code), []byte(g.code)) != 1 {
			c.JSON(401, gin.H{"error": "体验码无效"})
			return
		}
		g.issue(c, accessCookie, c.GetString("demo_uid"))
		c.JSON(200, gin.H{"unlocked": true})
	})
	api.Use(func(c *gin.Context) {
		var input string
		switch c.FullPath() {
		case "/api/plan":
			input = c.MustGet("demo_payload").(RequestPayload).Intent
		case "/api/chat":
			var req ChatPayload
			if c.ShouldBindJSON(&req) != nil {
				c.AbortWithStatusJSON(400, gin.H{"error": "消息参数无效"})
				return
			}
			input = req.Message
		default:
			return
		}
		if strings.TrimSpace(input) == "" || utf8.RuneCountInString(input) > 2000 {
			c.AbortWithStatusJSON(400, gin.H{"error": "请输入 1–2000 个字符"})
			return
		}
		if !g.allow("live:"+c.ClientIP(), 10) {
			limited(c)
			return
		}
		if meter == nil {
			c.AbortWithStatusJSON(503, gin.H{"error": "当前未配置模型，可浏览展示内容", "code": "DEMO_NO_MODEL"})
			return
		}
		c.Set("message", input)
	})
	api.POST("/chat", func(c *gin.Context) {
		answer, err := meter.Generate(c.Request.Context(), []*schema.Message{
			schema.SystemMessage("你是 ScholarAgent 科研工作台的问答助手。公网问答为单轮，无多轮记忆。仅回答问题，可以展示示例代码，不能声称运行了代码或验证了实验。公网可规划、审批和取消，执行接口返回 403。本地完整模式需审批的计划未审批时执行返回 409。持久化 PlanStore 可恢复计划和事件，恢复执行需重新调用 /execute。单次依赖安装节点内最多 3 次尝试（含首次），节点级重试受计划预算约束。产品与 Eval 中的历史离线意图分类评测比较规则、LLM 与自动回退三种策略，不能当作当前问答准确率。"),
			schema.UserMessage(c.GetString("message")),
		})
		if err != nil || answer == nil || strings.TrimSpace(answer.Content) == "" {
			demoModelError(c, err)
			return
		}
		c.JSON(200, gin.H{"response": answer.Content})
	})
	var chat planner.ChatModel
	if meter != nil {
		chat = meter
	}
	runtime := newPlanRuntime(planner.NewPlannerWithModel(chat), store.NewBoundedMemoryPlanStore(128), nil, nil)
	runtime.public = true
	runtime.register(api)
}

func limited(c *gin.Context) {
	c.AbortWithStatusJSON(429, gin.H{"error": "请求频繁，请稍后再试", "code": "DEMO_RATE_LIMIT"})
}
