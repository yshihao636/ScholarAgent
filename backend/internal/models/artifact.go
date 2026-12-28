package models

import (
	"encoding/base64"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"strings"
	"time"
)

// Artifact is a structured output produced by a task and consumed by downstream tasks.
type Artifact struct {
	Key            string         `json:"key"`
	Type           string         `json:"type"`
	ProducerTaskID string         `json:"producer_task_id"`
	Value          string         `json:"value,omitempty"`
	Location       string         `json:"location,omitempty"`
	Metadata       map[string]any `json:"metadata,omitempty"`
	CreatedAt      time.Time      `json:"created_at"`
}

// ArtifactSource identifies the producer independently of the content supplied to the model.
type ArtifactSource struct {
	ProducerTaskID string `json:"producer_task_id"`
	SourceType     string `json:"source_type"`
}

func IsPaperExecution(source string) bool {
	switch source {
	case "paper_code_execute", "fix_and_rerun", "baseline_run", "execute_code":
		return true
	}
	return false
}

// ValidPlotHeader checks encoded raster metadata only. It makes no claim about image contents.
func ValidPlotHeader(encoded string) bool {
	if strings.HasPrefix(encoded, "data:image/") {
		_, encoded, _ = strings.Cut(encoded, ",")
	}
	decoder := base64.NewDecoder(base64.StdEncoding, strings.NewReader(encoded))
	cfg, _, err := image.DecodeConfig(io.LimitReader(decoder, 64<<10))
	return err == nil && cfg.Width > 0 && cfg.Height > 0
}
