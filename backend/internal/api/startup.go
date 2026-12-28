package api

import (
	"log"
	"net"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
)

func PublicReadonly() bool {
	switch strings.TrimSpace(os.Getenv("DEMO_MODE")) {
	case "":
		return false
	case "public_readonly":
		return true
	default:
		panic("invalid DEMO_MODE")
	}
}

func ConfigureLogging(local func()) {
	if !PublicReadonly() {
		local()
		return
	}
	log.SetOutput(os.Stdout)
	gin.DefaultWriter = os.Stdout
	gin.DefaultErrorWriter = os.Stdout
}

func HTTPServer(addr string, handler http.Handler) *http.Server {
	server := &http.Server{Addr: addr, Handler: handler, ReadHeaderTimeout: 10 * time.Second, ReadTimeout: 5 * time.Minute, WriteTimeout: 5 * time.Minute, IdleTimeout: 10 * time.Minute}
	if PublicReadonly() {
		server.ReadTimeout = 30 * time.Second
		server.WriteTimeout = 60 * time.Second
	}
	return server
}

// Gin checks the forwarding chain for ClientIP. Trust the protocol only from
// a direct peer in that same list.
func configureProxies(r *gin.Engine) []*net.IPNet {
	var proxies []string
	var trusted []*net.IPNet
	for _, entry := range strings.Split(os.Getenv("TRUSTED_PROXIES"), ",") {
		value := strings.TrimSpace(entry)
		if value == "" {
			continue
		}
		if ip := net.ParseIP(value); ip != nil {
			if ip.To4() != nil {
				value = ip.String() + "/32"
			} else {
				value += "/128"
			}
		}
		_, network, err := net.ParseCIDR(value)
		if err != nil {
			panic("invalid TRUSTED_PROXIES")
		}
		trusted = append(trusted, network)
		proxies = append(proxies, value)
	}
	if err := r.SetTrustedProxies(proxies); err != nil {
		panic(err)
	}
	return trusted
}
