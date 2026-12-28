package api

import (
	"bytes"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"io"
	"mime"
	"net"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
)

const accessCookie = "sa_demo_access"

type demoGuard struct {
	key       []byte
	code      string
	trusted   []*net.IPNet
	origins   map[string]bool
	mu        sync.Mutex
	hits      map[string][]time.Time
	nextSweep time.Time
}

func newGuard(trusted []*net.IPNet) *demoGuard {
	key := []byte(os.Getenv("DEMO_COOKIE_SECRET"))
	if len(key) == 0 {
		key = make([]byte, 32)
		rand.Read(key)
	}
	g := &demoGuard{key: key, code: strings.TrimSpace(os.Getenv("DEMO_ACCESS_CODE")), trusted: trusted, origins: map[string]bool{}, hits: map[string][]time.Time{}}
	for _, v := range strings.Split(os.Getenv("CORS_ALLOWED_ORIGINS"), ",") {
		if origin := strings.TrimSpace(v); origin != "" && origin != "*" && origin != "null" {
			g.origins[origin] = true
		}
	}
	return g
}

func (g *demoGuard) allow(ip string, limit int) bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	now := time.Now()
	cut := now.Add(-time.Minute)
	if !now.Before(g.nextSweep) {
		for k, v := range g.hits {
			if !v[len(v)-1].After(cut) {
				delete(g.hits, k)
			}
		}
		g.nextSweep = now.Add(time.Minute)
	}
	h := g.hits[ip]
	if h == nil && len(g.hits) >= 16384 {
		return false
	}
	for len(h) > 0 && !h[0].After(cut) {
		h = h[1:]
	}
	if len(h) >= limit {
		return false
	}
	g.hits[ip] = append(h, now)
	return true
}

func (g *demoGuard) scheme(c *gin.Context) string {
	if c.Request.TLS != nil {
		return "https"
	}
	peer := net.ParseIP(c.RemoteIP())
	for _, cidr := range g.trusted {
		if cidr.Contains(peer) && c.GetHeader("X-Forwarded-Proto") == "https" {
			return "https"
		}
	}
	return "http"
}

func (g *demoGuard) signature(name, data string) string {
	h := hmac.New(sha256.New, g.key)
	io.WriteString(h, name+"|"+data)
	if name == accessCookie {
		io.WriteString(h, "|"+g.code)
	}
	return base64.RawURLEncoding.EncodeToString(h.Sum(nil))
}

func (g *demoGuard) read(c *gin.Context, name string) string {
	v, _ := c.Cookie(name)
	parts := strings.Split(v, ".")
	if len(parts) != 3 {
		return ""
	}
	expires, err := strconv.ParseInt(parts[1], 10, 64)
	if err != nil || time.Now().Unix() >= expires || !hmac.Equal([]byte(parts[2]), []byte(g.signature(name, parts[0]+"."+parts[1]))) {
		return ""
	}
	return parts[0]
}

func (g *demoGuard) issue(c *gin.Context, name, id string) {
	ttl := cookieMaxAgeSeconds()
	data := id + "." + strconv.FormatInt(time.Now().Unix()+int64(ttl), 10)
	c.SetSameSite(http.SameSiteLaxMode)
	c.SetCookie(name, data+"."+g.signature(name, data), ttl, "", "", g.scheme(c) == "https", true)
}

func (g *demoGuard) corsAndLimit(c *gin.Context) {
	path := c.FullPath()
	if c.Request.URL.Path != "/api" && !strings.HasPrefix(c.Request.URL.Path, "/api/") {
		return
	}
	c.Header("Cache-Control", "private, no-store")
	limit := int64(64 << 10)
	if path == "/api/demo/unlock" {
		limit = 1024
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, limit)
	origin := c.GetHeader("Origin")
	sameOrigin := strings.EqualFold(origin, g.scheme(c)+"://"+c.Request.Host)
	if path == "/api/demo/cases/:id" && c.Request.Method == http.MethodGet {
		// Same-origin deployments need no CORS headers. A split-port dev server
		// can read public snapshots without sending credentials.
		if !sameOrigin && g.origins[origin] {
			c.Header("Access-Control-Allow-Origin", origin)
		}
		return
	}
	allowed := sameOrigin || g.origins[origin]
	c.Header("Vary", "Origin")
	if allowed {
		c.Header("Access-Control-Allow-Origin", origin)
		c.Header("Access-Control-Allow-Credentials", "true")
		c.Header("Access-Control-Allow-Headers", "Content-Type, X-Session-Id, X-User-Id")
		c.Header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
	}
	if c.Request.Method == "OPTIONS" {
		if !allowed {
			c.AbortWithStatus(403)
			return
		}
		c.AbortWithStatus(204)
		return
	}
	c.Set("demo_origin_allowed", allowed)
}

func (g *demoGuard) protect(c *gin.Context) {
	path := c.FullPath()
	if c.Request.Method == "POST" {
		if !c.GetBool("demo_origin_allowed") {
			c.AbortWithStatusJSON(403, gin.H{"error": "同源校验失败"})
			return
		}
		media, _, err := mime.ParseMediaType(c.GetHeader("Content-Type"))
		if err != nil || media != "application/json" {
			c.AbortWithStatusJSON(415, gin.H{"error": "需要 application/json"})
			return
		}
		body, err := io.ReadAll(c.Request.Body)
		if err != nil {
			c.AbortWithStatusJSON(413, gin.H{"error": "请求体过大或无法读取"})
			return
		}
		c.Request.Body = io.NopCloser(bytes.NewReader(body))
	}
	uid := g.read(c, anonUserCookieName)
	if uid == "" {
		uid = uuid.NewString()
		g.issue(c, anonUserCookieName, uid)
	}
	c.Set("demo_uid", uid)
	unlocked := g.code == "" || g.read(c, accessCookie) == uid
	c.Set("unlocked", unlocked)
	if path == "/api/plan" {
		var req struct {
			Intent      string            `json:"intent"`
			Attachments []json.RawMessage `json:"attachments"`
		}
		if c.ShouldBindJSON(&req) != nil {
			c.AbortWithStatusJSON(400, gin.H{"error": "计划参数无效"})
			return
		}
		if len(req.Attachments) > 0 {
			blocked(c)
			return
		}
		c.Set("demo_payload", RequestPayload{Intent: req.Intent})
	}
	if strings.HasPrefix(path, "/api/demo/") {
		return
	}
	if !unlocked {
		c.AbortWithStatusJSON(401, gin.H{"error": "请先输入体验码", "code": "DEMO_LOCKED"})
		return
	}
}

func blocked(c *gin.Context) {
	c.AbortWithStatusJSON(403, gin.H{"error": "公开演示不提供此操作", "code": "DEMO_READONLY_BLOCKED"})
}
