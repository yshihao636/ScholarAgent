package api

import (
	"context"
	"errors"
	"strings"
	"sync"
	"time"

	"scholar-agent-backend/internal/appconfig"
	"scholar-agent-backend/internal/planner"

	"github.com/cloudwego/eino-ext/components/model/openai"
	"github.com/cloudwego/eino/components/model"
	"github.com/cloudwego/eino/schema"
	"github.com/gin-gonic/gin"
)

const (
	publicMaxTokens    = 3072
	publicModelTimeout = 45 * time.Second
)

var errRate = errors.New("public model usage limit reached")

// MeteredChatModel is shared between chat and planning for the process lifetime.
// Failed calls stay charged. A busy rejection never reaches the provider.
type MeteredChatModel struct {
	inner               planner.ChatModel
	mu                  sync.Mutex
	day                 string
	daily, used, active int
}

func newMeter(inner planner.ChatModel, daily int) *MeteredChatModel {
	return &MeteredChatModel{inner: inner, daily: daily}
}

func publicModel() *MeteredChatModel {
	cfg, err := appconfig.ResolveLLMConfig(false)
	if err != nil {
		return nil
	}
	tokens := publicMaxTokens
	config := &openai.ChatModelConfig{
		APIKey: cfg.APIKey, BaseURL: cfg.BaseURL, Model: cfg.Model,
		MaxTokens: &tokens, Timeout: publicModelTimeout,
	}
	name := strings.ToLower(cfg.Model)
	if strings.HasPrefix(name, "qwen3") || strings.HasPrefix(name, "qwen-") || strings.HasPrefix(name, "deepseek") {
		config.ExtraFields = map[string]any{"enable_thinking": false}
	}
	chat, err := openai.NewChatModel(context.Background(), config)
	if err != nil {
		return nil
	}
	return newMeter(chat, positiveEnvInt("DEMO_DAILY_QUOTA", 200))
}

func (m *MeteredChatModel) Generate(ctx context.Context, input []*schema.Message, opts ...model.Option) (*schema.Message, error) {
	m.mu.Lock()
	day := time.Now().UTC().Format(time.DateOnly)
	if day != m.day {
		m.day = day
		m.used = 0
	}
	if m.active >= 4 || m.used >= m.daily {
		m.mu.Unlock()
		return nil, errRate
	}
	m.active++
	m.used++
	m.mu.Unlock()
	defer func() { m.mu.Lock(); m.active--; m.mu.Unlock() }()
	ctx, cancel := context.WithTimeout(ctx, publicModelTimeout)
	defer cancel()
	return m.inner.Generate(ctx, input, append(opts, model.WithMaxTokens(publicMaxTokens))...)
}

func demoModelError(c *gin.Context, err error) {
	if errors.Is(err, errRate) {
		c.JSON(429, gin.H{"error": "模型并发或当日额度已达上限", "code": "DEMO_QUOTA"})
		return
	}
	c.JSON(503, gin.H{"error": "模型暂不可用，请稍后重试", "code": "DEMO_MODEL_ERROR"})
}
