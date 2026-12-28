package evalrunner

import (
	"encoding/json"
	"fmt"
	"math"
	"slices"
	"strings"
	"time"
)

type Filters struct {
	Cases []string `json:"cases"`
	Split string   `json:"split"`
}

type Parameters struct {
	Temperature     float32 `json:"temperature"`
	MaxOutputTokens int     `json:"max_output_tokens"`
	TokenBudgetMode string  `json:"token_budget_mode"`
	TimeoutSeconds  int     `json:"timeout_seconds"`
	Concurrency     int     `json:"concurrency"`
	Retries         int     `json:"retries"`
	Claim           *Budget `json:"claim_evidence,omitempty"`
	Coding          *Budget `json:"research_coding,omitempty"`
}

type Budget struct {
	Field                   string `json:"field"`
	Limit                   int    `json:"limit"`
	TemperatureSent         bool   `json:"temperature_sent"`
	MaxTokensSent           bool   `json:"max_tokens_sent"`
	MaxCompletionTokensSent bool   `json:"max_completion_tokens_sent"`
	RejectedField           string `json:"rejected_field,omitempty"`
}

func (o options) budget(limit int) *Budget {
	field := o.mode
	if field == "auto" {
		field = "max_tokens"
		name := strings.ToLower(o.model)
		if strings.Contains(name, "reasoner") || strings.HasSuffix(name, "-thinking") {
			field = "max_completion_tokens"
		}
	}
	if o.limit > 0 {
		limit = o.limit
	}
	return &Budget{Field: field, Limit: limit}
}

// Check the serialized wire format, including an explicit zero temperature.
// Don't silently run a comparison if a library drops or changes a parameter.
func (b *Budget) checkRequest(data []byte, temp float32) bool {
	var req struct {
		Temperature *float32 `json:"temperature"`
		Max         *int     `json:"max_tokens"`
		Completion  *int     `json:"max_completion_tokens"`
	}
	if json.Unmarshal(data, &req) != nil {
		return false
	}
	b.TemperatureSent = req.Temperature != nil
	b.MaxTokensSent = req.Max != nil
	b.MaxCompletionTokensSent = req.Completion != nil
	if req.Temperature == nil || *req.Temperature != temp {
		return false
	}
	if b.Field == "max_tokens" {
		return req.Max != nil && *req.Max == b.Limit && req.Completion == nil
	}
	return req.Completion != nil && *req.Completion == b.Limit && req.Max == nil
}

func (b *Budget) rejection(data []byte) {
	var resp struct {
		Error struct {
			Param   string
			Message string
		}
	}
	if json.Unmarshal(data, &resp) != nil {
		return
	}
	for _, field := range []string{b.Field, "temperature"} {
		if resp.Error.Param == field || (resp.Error.Param == "" && strings.Contains(resp.Error.Message, field)) {
			b.RejectedField = field
			return
		}
	}
}

func (o options) selectCases(r *Report) ([]Claim, []Coding, error) {
	if o.split != "all" && o.split != "dev" && o.split != "holdout" {
		return nil, nil, fmt.Errorf("invalid -split %q", o.split)
	}
	if o.split != "all" && o.suite == "research_coding" {
		return nil, nil, fmt.Errorf("-split requires Claim cases")
	}
	if o.limit < 0 || o.timeout <= 0 || int64(o.timeout) > math.MaxInt64/int64(time.Second) || math.IsNaN(o.temperature) || o.temperature < 0 || o.temperature > 2 {
		return nil, nil, fmt.Errorf("require temperature in [0,2], nonnegative token cap and positive timeout in seconds")
	}
	if o.mode != "auto" && o.mode != "max_tokens" && o.mode != "max_completion_tokens" {
		return nil, nil, fmt.Errorf("invalid -token-budget-mode %q", o.mode)
	}
	r.Parameters = Parameters{Temperature: float32(o.temperature), MaxOutputTokens: o.limit, TokenBudgetMode: o.mode, TimeoutSeconds: o.timeout, Concurrency: 1}
	r.Filters.Split = o.split
	r.PartialSample = o.cases != "" || o.split != "all"
	ids := map[string]bool{}
	if o.cases != "" {
		for _, id := range strings.Split(o.cases, ",") {
			id = strings.TrimSpace(id)
			if _, dup := ids[id]; dup || id == "" {
				return nil, nil, fmt.Errorf("empty or duplicate case ID %q", id)
			}
			ids[id] = false
			r.Filters.Cases = append(r.Filters.Cases, id)
		}
	}
	selected := func(id string) bool {
		if len(ids) == 0 {
			return true
		}
		if _, ok := ids[id]; ok {
			ids[id] = true
			return true
		}
		return false
	}
	var claims []Claim
	var coding []Coding
	var err error
	if o.suite != "research_coding" {
		claims, err = Claims()
		if err != nil {
			return nil, nil, err
		}
		claims = slices.DeleteFunc(claims, func(c Claim) bool { return !selected(c.ID) || (o.split != "all" && o.split != c.Split) })
		if len(claims) > 0 {
			r.ClaimSHA256 = ClaimDigest
			r.ClaimVersion = ClaimVersion
			r.Parameters.Claim = o.budget(4096)
		}
	}
	if o.suite != "claim_evidence" {
		coding, err = CodingTasks()
		if err != nil {
			return nil, nil, err
		}
		coding = slices.DeleteFunc(coding, func(c Coding) bool { return !selected(c.ID) })
		if len(coding) > 0 {
			r.CodingSHA256 = CodingDigest
			r.Parameters.Coding = o.budget(8192)
		}
	}
	for _, id := range r.Filters.Cases {
		if !ids[id] {
			return nil, nil, fmt.Errorf("unknown case ID %q in suite %s", id, o.suite)
		}
	}
	r.Reliability.Planned = len(claims) + len(coding)
	if r.Reliability.Planned == 0 {
		return nil, nil, fmt.Errorf("no cases match filters")
	}
	return claims, coding, nil
}
