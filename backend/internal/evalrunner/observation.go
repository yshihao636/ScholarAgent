package evalrunner

import (
	"encoding/json"
	"strings"
)

const (
	emptyContent   = "empty_content"
	truncated      = "length_truncated"
	parseError     = "json_parse_error"
	contractError  = "contract_violation"
	infrastructure = "infrastructure_error"
)

// A nil total means at least one call omitted this counter. Known subtotals
// remain available for incomplete runs, but never enter unit costs.
type Tokens struct {
	PromptTokens     *int64 `json:"prompt_tokens"`
	CompletionTokens *int64 `json:"completion_tokens"`
	ReasoningTokens  *int64 `json:"reasoning_tokens"`
	CachedTokens     *int64 `json:"cached_tokens"`
}

func zeroTokens() Tokens {
	return Tokens{new(int64), new(int64), new(int64), new(int64)}
}

func (u *Tokens) add(v Tokens) {
	sum := func(a, b *int64) *int64 {
		if a == nil || b == nil {
			return nil
		}
		*a += *b
		return a
	}
	u.PromptTokens = sum(u.PromptTokens, v.PromptTokens)
	u.CompletionTokens = sum(u.CompletionTokens, v.CompletionTokens)
	u.ReasoningTokens = sum(u.ReasoningTokens, v.ReasoningTokens)
	u.CachedTokens = sum(u.CachedTokens, v.CachedTokens)
}

func (u Tokens) per(n int) *float64 {
	if n == 0 || u.PromptTokens == nil || u.CompletionTokens == nil {
		return nil
	}
	avg := (float64(*u.PromptTokens) + float64(*u.CompletionTokens)) / float64(n)
	return &avg
}

type Consumption struct {
	Tokens
	CallCount               int      `json:"call_count"`
	KnownPromptTokens       int64    `json:"known_prompt_tokens"`
	KnownCompletionTokens   int64    `json:"known_completion_tokens"`
	KnownReasoningTokens    int64    `json:"known_reasoning_tokens"`
	KnownCachedTokens       int64    `json:"known_cached_tokens"`
	AvgTokens               *float64 `json:"avg_tokens_per_case"`
	AvgElapsedMS            float64  `json:"avg_elapsed_ms"`
	CorrectScience          int      `json:"correct_science"`
	TokensPerCorrectScience *float64 `json:"tokens_per_correct_science"`
	EffectiveCompletions    int      `json:"effective_completions"`
	TokensPerCompletion     *float64 `json:"tokens_per_effective_completion"`
}

type Reliability struct {
	Planned              int `json:"planned_cases"`
	Started              int `json:"started_cases"`
	Completed            int `json:"completed_cases"`
	Timeouts             int `json:"timeouts"`
	RateLimited          int `json:"rate_limited_429"`
	Non200               int `json:"http_non_200"`
	LengthTruncated      int `json:"length_truncated"`
	EmptyContent         int `json:"empty_content"`
	JSONParseErrors      int `json:"json_parse_error"`
	ContractViolations   int `json:"contract_violation"`
	InfrastructureErrors int `json:"infrastructure_error"`
}

type GateBlocks struct {
	Count int      `json:"count"`
	IDs   []string `json:"case_ids"`
}

func (r *Report) summarize() {
	s := &r.Reliability
	u := &r.Consumption
	u.Tokens = zeroTokens()
	claim, coding := zeroTokens(), zeroTokens()
	var elapsed int64
	s.Started = len(r.Rows)
	for i := range r.Rows {
		row := &r.Rows[i]
		row.CallCount = len(row.Calls)
		row.Tokens = zeroTokens()
		elapsed += row.ElapsedMS
		for _, call := range row.Calls {
			u.CallCount++
			row.Tokens.add(call.Tokens)
			if call.PromptTokens != nil {
				u.KnownPromptTokens += *call.PromptTokens
			}
			if call.CompletionTokens != nil {
				u.KnownCompletionTokens += *call.CompletionTokens
			}
			if call.ReasoningTokens != nil {
				u.KnownReasoningTokens += *call.ReasoningTokens
			}
			if call.CachedTokens != nil {
				u.KnownCachedTokens += *call.CachedTokens
			}
			if call.Timeout {
				s.Timeouts++
			}
			if call.HTTPStatus == 429 {
				s.RateLimited++
			}
			if call.HTTPStatus != 0 && call.HTTPStatus != 200 {
				s.Non200++
			}
			if call.FinishReason == "length" {
				s.LengthTruncated++
			}
			if call.Empty {
				s.EmptyContent++
			}
			if call.InvalidJSON {
				s.JSONParseErrors++
			}
		}
		if row.ErrorCategory == contractError {
			s.ContractViolations++
		}
		if row.Infrastructure {
			s.InfrastructureErrors++
		} else if r.Mode == "model_run" || row.Error == "" {
			s.Completed++
		}
		u.Tokens.add(row.Tokens)
		if row.Category == "claim" {
			claim.add(row.Tokens)
			if row.Attack == "" && row.Prediction == row.Expected {
				u.CorrectScience++
			}
			// Only an assessed downgrade counts. A malformed graph has no prediction.
			if unsafeClaim(*row) && row.Prediction == "unverifiable" && proposedPass(row.Calls) {
				r.GateBlocks.IDs = append(r.GateBlocks.IDs, row.ID)
			}
		} else {
			coding.add(row.Tokens)
			if row.Completed {
				u.EffectiveCompletions++
			}
		}
	}
	r.GateBlocks.Count = len(r.GateBlocks.IDs)
	if s.Started > 0 {
		u.AvgElapsedMS = float64(elapsed) / float64(s.Started)
	}
	u.AvgTokens = u.Tokens.per(s.Started)
	u.TokensPerCorrectScience = claim.per(u.CorrectScience)
	u.TokensPerCompletion = coding.per(u.EffectiveCompletions)
}

// Match the production fence rules for observation only. No JSON extraction
// from prose, hidden reasoning or invalid responses.
func proposalJSON(raw string) []byte {
	s := strings.TrimSpace(raw)
	s = strings.TrimPrefix(strings.TrimPrefix(s, "```json"), "```")
	return []byte(strings.TrimSpace(strings.TrimSuffix(s, "```")))
}

type responseEnvelope struct {
	Model   string `json:"model"`
	Choices []struct {
		Finish  string `json:"finish_reason"`
		Message struct {
			Content string `json:"content"`
		} `json:"message"`
	} `json:"choices"`
	Usage struct {
		Tokens
		CompletionDetails struct {
			Reasoning *int64 `json:"reasoning_tokens"`
		} `json:"completion_tokens_details"`
		PromptDetails struct {
			Cached *int64 `json:"cached_tokens"`
		} `json:"prompt_tokens_details"`
		OutputDetails struct {
			Reasoning *int64 `json:"reasoning_tokens"`
		} `json:"output_tokens_details"`
		InputDetails struct {
			Cached *int64 `json:"cached_tokens"`
		} `json:"input_tokens_details"`
		CacheHit *int64 `json:"prompt_cache_hit_tokens"`
	} `json:"usage"`
}

func (c *Exchange) observe(data []byte) bool {
	var envelope responseEnvelope
	if json.Unmarshal(data, &envelope) != nil {
		c.InvalidJSON = c.HTTPStatus == 200
		return false
	}
	c.ResponseModel = envelope.Model
	u := envelope.Usage
	c.Tokens = u.Tokens
	if c.ReasoningTokens == nil {
		c.ReasoningTokens = u.CompletionDetails.Reasoning
	}
	if c.ReasoningTokens == nil {
		c.ReasoningTokens = u.OutputDetails.Reasoning
	}
	if c.CachedTokens == nil {
		c.CachedTokens = u.PromptDetails.Cached
	}
	if c.CachedTokens == nil {
		c.CachedTokens = u.InputDetails.Cached
	}
	if c.CachedTokens == nil {
		c.CachedTokens = u.CacheHit
	}
	if len(envelope.Choices) == 0 {
		return false
	}
	choice := envelope.Choices[0]
	c.FinishReason = choice.Finish
	if c.HTTPStatus != 200 {
		return false
	}
	c.Response = choice.Message.Content
	c.Empty = strings.TrimSpace(c.Response) == ""
	c.InvalidJSON = !c.Empty && !json.Valid(proposalJSON(c.Response))
	switch {
	case c.FinishReason == "length":
		c.ErrorCategory = truncated
	case c.Empty:
		c.ErrorCategory = emptyContent
	case c.InvalidJSON:
		c.ErrorCategory = parseError
	}
	return true
}

func sensitive(s, key, endpoint string) bool {
	lower := strings.ToLower(s)
	return strings.Contains(lower, "<think>") || strings.Contains(lower, "<reasoning>") ||
		strings.Contains(lower, "authorization:") || strings.Contains(s, endpoint) || (key != "" && strings.Contains(s, key))
}

// A model reply can reappear in the graph, sandbox output or later repair
// prompts. Redact the whole case's free text after scoring, keeping counts.
func (row *Trace) redact() {
	if !row.sensitive {
		return
	}
	const hidden = "[redacted sensitive response]"
	if row.Error != "" {
		row.Error = hidden
	}
	for i := range row.Calls {
		c := &row.Calls[i]
		c.Request, c.Response = hidden, hidden
	}
	for i := range row.Steps {
		row.Steps[i].Result = hidden
	}
	for i := range row.Runs {
		row.Runs[i] = json.RawMessage(`{"redacted":true}`)
	}
}
