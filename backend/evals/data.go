// Package evals embeds versioned cases so the runner never reads model-selected paths.
package evals

import "embed"

//go:embed claim_evidence/*.jsonl research_coding/*.jsonl research_coding/check.py
//go:embed research_coding/debug-*/run.py research_coding/debug-*/stages/*.py
//go:embed research_coding/bench-*/model.py research_coding/bench-*/data.csv research_coding/bench-*/data.jsonl
var Files embed.FS
