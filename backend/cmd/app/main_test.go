package main

import (
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/gin-gonic/gin"
)

func TestSPAFallback(t *testing.T) {
	r := gin.New()
	serveFrontend(r, fstest.MapFS{"index.html": {Data: []byte("home")}, "placeholder.txt": {Data: []byte("secret")}, "app.js": {Data: []byte("script")}})
	for path, body := range map[string]string{"/": "home", "/index.html": "home", "/case/demo": "home", "/app.js": "script", "/placeholder.txt": "", "/api/missing": ""} {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest("GET", path, nil))
		if body != "" && (w.Code != 200 || w.Body.String() != body || w.Header().Get("Location") != "") || body == "" && (w.Code != 404 || strings.Contains(w.Body.String(), "secret")) {
			t.Fatalf("%s %d %s", path, w.Code, w.Body)
		}
	}
}

func TestEmbeddedCaching(t *testing.T) {
	r := gin.New()
	serveFrontend(r, fstest.MapFS{"index.html": {Data: []byte("home")}, "assets/index-a1.js": {Data: []byte("app")}})
	for _, path := range []string{"/assets/missing.js", "/missing.png", "/nested/missing.css", "/not-found.pdf"} {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest("GET", path, nil))
		if w.Code != 404 || w.Header().Get("Cache-Control") != "" {
			t.Errorf("%s: %d", path, w.Code)
		}
	}
	w := httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest("GET", "/assets/index-a1.js", nil))
	if w.Code != 200 || w.Header().Get("Cache-Control") != "public, max-age=31536000, immutable" {
		t.Error("versioned asset caching")
	}
	for _, path := range []string{"/", "/index.html", "/case/demo"} {
		w = httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest("GET", path, nil))
		tag := w.Header().Get("ETag")
		if w.Code != 200 || tag == "" || w.Header().Get("Cache-Control") != "no-cache" {
			t.Errorf("invalid index headers %s", path)
		}
		req := httptest.NewRequest("GET", path, nil)
		req.Header.Set("If-None-Match", tag)
		w = httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code != 304 || w.Body.Len() != 0 {
			t.Errorf("not revalidated %s", path)
		}
	}
}
