package main

import (
	"context"
	"fmt"
	"os"
	"os/signal"

	"scholar-agent-backend/internal/evalrunner"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	if err := evalrunner.Run(ctx, os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
