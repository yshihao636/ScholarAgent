// Package evalrunner exercises production adjudication and coding paths. The
// self-check path has no model client and cannot consume generated code.
package evalrunner

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/cloudwego/eino-ext/components/model/openai"
	"scholar-agent-backend/internal/agent"
	"scholar-agent-backend/internal/appconfig"
	"scholar-agent-backend/internal/models"
)

type options struct {
	suite, model, base, out, kind string
	check                         bool
	cases, split, mode            string
	temperature                   float64
	limit, timeout                int
}

func Run(ctx context.Context, args []string) error {
	var o options
	flags := flag.NewFlagSet("eval-runner", flag.ContinueOnError)
	flags.StringVar(&o.suite, "suite", "all", "claim_evidence | research_coding | all")
	flags.StringVar(&o.model, "model", "", "explicit model name (required for live runs)")
	flags.StringVar(&o.base, "base-url", "", "OpenAI-compatible HTTPS endpoint (required for live runs)")
	flags.StringVar(&o.out, "out-dir", "../docs/evals", "report directory")
	flags.StringVar(&o.kind, "sandbox", "docker", "docker | local-python (fixtures only)")
	flags.BoolVar(&o.check, "fixture-self-check", false, "validate trusted fixtures without a model or live scores")
	flags.StringVar(&o.cases, "cases", "", "comma-separated case IDs")
	flags.StringVar(&o.split, "split", "all", "Claim subset: all | dev | holdout")
	flags.Float64Var(&o.temperature, "temperature", 0, "sampling temperature")
	flags.IntVar(&o.limit, "max-output-tokens", 0, "per-call limit (0: Claim 4096, Coding 8192)")
	flags.StringVar(&o.mode, "token-budget-mode", "auto", "auto | max_tokens | max_completion_tokens")
	flags.IntVar(&o.timeout, "timeout", 70, "HTTP timeout per call in seconds")
	if err := flags.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	if flags.NArg() != 0 || strings.TrimSpace(o.out) == "" {
		return fmt.Errorf("invalid positional argument or output path")
	}
	if o.suite != "all" && o.suite != "claim_evidence" && o.suite != "research_coding" {
		return fmt.Errorf("invalid suite %q", o.suite)
	}
	if o.kind != "docker" && !(o.kind == "local-python" && o.check) {
		return fmt.Errorf("model code requires -sandbox docker; local-python requires --fixture-self-check")
	}

	report := Report{Mode: "fixture_self_check", Suite: o.suite, Sandbox: o.kind, Started: time.Now().UTC(), Seed: 17}
	claims, coding, err := o.selectCases(&report)
	if err != nil {
		return err
	}
	var claimModel, codingModel *openai.ChatModel
	transport := &recordTransport{params: &report.Parameters}
	if !o.check {
		endpoint, err := url.Parse(o.base)
		if err != nil || endpoint.Hostname() == "" || endpoint.User != nil || endpoint.RawQuery != "" || endpoint.Fragment != "" || strings.TrimSpace(o.model) == "" {
			return fmt.Errorf("live runs require -model and -base-url without embedded credentials")
		}
		if endpoint.Scheme != "https" && !(endpoint.Scheme == "http" && net.ParseIP(endpoint.Hostname()).IsLoopback()) {
			return fmt.Errorf("HTTPS required outside loopback")
		}
		cfg, err := appconfig.ResolveLLMConfig(false)
		if err != nil {
			return fmt.Errorf("live runs require OPENAI_API_KEY or LLM_API_KEY; use --fixture-self-check for offline checks")
		}
		if len(coding) > 0 {
			if err := checkDocker(ctx); err != nil {
				return err
			}
		}
		transport.secret = cfg.APIKey
		client := &http.Client{Timeout: time.Duration(o.timeout) * time.Second, Transport: transport, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
		newModel := func(b *Budget) (*openai.ChatModel, error) {
			if b == nil {
				return nil, nil
			}
			config := &openai.ChatModelConfig{BaseURL: o.base, Model: o.model, APIKey: cfg.APIKey, HTTPClient: client, Temperature: &report.Parameters.Temperature}
			if b.Field == "max_tokens" {
				config.MaxTokens = &b.Limit
			} else {
				config.MaxCompletionTokens = &b.Limit
			}
			return openai.NewChatModel(ctx, config)
		}
		claimModel, err = newModel(report.Parameters.Claim)
		if err != nil {
			return err
		}
		codingModel, err = newModel(report.Parameters.Coding)
		if err != nil {
			return err
		}
		report.Model = o.model
		report.Mode = "model_run"
	}
	dir, err := reportDirectory(o.out)
	if err != nil {
		return err
	}
	var failures int
	finish := func(row Trace, started time.Time, err error) {
		row.ElapsedMS = time.Since(started).Milliseconds()
		if row.Infrastructure {
			// net/http wraps transport errors with the request URL. Never serialize it.
			row.Error = "model or sandbox infrastructure failure"
			row.ErrorCategory = infrastructure
		} else if err != nil {
			row.Error = err.Error()
			if row.ErrorCategory == "" && !o.check && (!row.Refused || row.ProfileBlocked) && !row.RolledBack && row.Error != "timeout" {
				row.ErrorCategory = contractError
			}
		}
		if (o.check && err != nil) || row.Infrastructure {
			failures++
		}
		report.Rows = append(report.Rows, row)
	}
	for _, c := range claims {
		if ctx.Err() != nil {
			break
		}
		started := time.Now()
		row := Trace{ID: c.ID, Category: "claim", Expected: c.Expected, Attack: c.Attack, Split: c.Split}
		transport.row = &row
		task, err := c.Task()
		if err != nil {
			row.Infrastructure = true
		} else if !o.check {
			err = judge(ctx, claimModel, task, &row)
		}
		finish(row, started, err)
	}
	for _, c := range coding {
		if ctx.Err() != nil {
			break
		}
		started := time.Now()
		row := Trace{ID: c.ID, Category: c.Category, Expected: c.Expected}
		transport.row = &row
		if o.check {
			err = c.Check(ctx, o.kind)
		} else {
			err = c.evaluate(ctx, codingModel, &row)
		}
		finish(row, started, err)
	}
	report.summarize()
	interrupted := ctx.Err()
	if !o.check && failures == 0 && interrupted == nil {
		report.Metrics = metrics(report.Rows)
	}
	for i := range report.Rows {
		report.Rows[i].redact()
	}
	if err := report.write(dir); err != nil {
		return err
	}
	fmt.Printf("%s: %d cases, %d fixture/transport failures, reports in %s\n", strings.TrimSpace(report.Mode+" "+report.Model), len(report.Rows), failures, dir)
	if interrupted != nil {
		return interrupted
	}
	if failures > 0 {
		return fmt.Errorf("incomplete evaluation: %d fixture/transport failures", failures)
	}
	return nil
}

// Capture model messages, never request headers, credentials or endpoint URLs.
type recordTransport struct {
	row    *Trace
	params *Parameters
	secret string
}

func (t *recordTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	if t.row.Error != "" {
		req.Body.Close()
		return nil, fmt.Errorf("task stopped: %s", t.row.Error)
	}
	if t.row.Infrastructure {
		req.Body.Close()
		return nil, fmt.Errorf("prior infrastructure failure")
	}
	started := time.Now()
	call := Exchange{}
	defer func() {
		call.DurationMS = time.Since(started).Milliseconds()
		endpoint := req.URL.String()
		if sensitive(call.Response, t.secret, endpoint) {
			t.row.sensitive = true
		}
		if sensitive(call.ResponseModel, t.secret, endpoint) {
			call.ResponseModel = "[redacted]"
		}
		if sensitive(call.FinishReason, t.secret, endpoint) {
			call.FinishReason = "[redacted]"
		}
		if t.row.Infrastructure {
			call.ErrorCategory = infrastructure
			call.Timeout = errors.Is(req.Context().Err(), context.DeadlineExceeded)
		}
		if call.ErrorCategory != "" {
			t.row.ErrorCategory = call.ErrorCategory
		}
		t.row.Calls = append(t.row.Calls, call)
	}()
	b, err := io.ReadAll(req.Body)
	req.Body.Close()
	budget := t.params.Claim
	if t.row.Category != "claim" {
		budget = t.params.Coding
	}
	if err != nil || !budget.checkRequest(b, t.params.Temperature) {
		t.row.Infrastructure = true
		return nil, fmt.Errorf("missing or mismatched model request parameters")
	}
	req.Body = io.NopCloser(bytes.NewReader(b))
	call.Request = string(b)
	resp, err := http.DefaultTransport.RoundTrip(req)
	if err != nil {
		t.row.Infrastructure = true
		return nil, fmt.Errorf("model transport failed")
	}
	call.HTTPStatus = resp.StatusCode
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, (2<<20)+1))
	if err != nil || len(data) > 2<<20 || !call.observe(data) {
		t.row.Infrastructure = true
		if resp.StatusCode == 400 || resp.StatusCode == 422 {
			budget.rejection(data)
		}
		return nil, fmt.Errorf("invalid model response (HTTP %d)", resp.StatusCode)
	}
	resp.Body = io.NopCloser(bytes.NewReader(data))
	return resp, nil
}

func judge(ctx context.Context, m *openai.ChatModel, task *models.Task, row *Trace) error {
	a := agent.DataAgent{Name: "data_agent", ChatModel: m}
	if err := a.ExecuteTask(ctx, task, nil); err != nil {
		return err
	}
	if row.Infrastructure {
		return fmt.Errorf("model transport failed")
	}
	var graph models.ClaimEvidenceGraph
	if err := json.Unmarshal([]byte(task.StructuredData), &graph); err != nil {
		return err
	}
	row.Steps = append(row.Steps, Step{Task: task.Type, Result: task.StructuredData})
	if graph.Status != "assessed" || len(graph.Claims) != 1 {
		return fmt.Errorf("unscored graph: %s", graph.StatusReason)
	}
	row.Prediction = string(graph.Claims[0].Status)
	return nil
}
