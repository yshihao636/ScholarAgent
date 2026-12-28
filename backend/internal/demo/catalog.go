// Package demo holds publishable, read-only material only.
package demo

import (
	_ "embed"
	"encoding/json"
)

type Case struct {
	ID            string `json:"id"`
	Title         string `json:"title"`
	Description   string `json:"description"`
	CaptureStatus string `json:"capture_status"`
}

// Keep the original JSON bytes out of the bootstrap response. Only decode
// display metadata at startup, never the full plan and event stream.
var (
	//go:embed fixtures/attention.json
	attention []byte
	//go:embed fixtures/debug.json
	debug []byte
	//go:embed fixtures/benchmark.json
	benchmark []byte

	Cases     []Case
	snapshots = make(map[string][]byte)
)

func init() {
	for _, raw := range [][]byte{attention, debug, benchmark} {
		var item Case
		if err := json.Unmarshal(raw, &item); err != nil {
			panic(err)
		}
		Cases = append(Cases, item)
		snapshots[item.ID] = raw
	}
}

func Snapshot(id string) ([]byte, bool) {
	raw, ok := snapshots[id]
	return raw, ok
}

//go:embed eval_summary.json
var Summary json.RawMessage
