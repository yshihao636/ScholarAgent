package appconfig

import (
	"os"
	"path/filepath"
	"testing"
)

func TestIsolatedConfig(t *testing.T) {
	d := t.TempDir()
	t.Chdir(d)
	if err := os.Mkdir("config", 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join("config", "config.toml"), []byte("[llm]\napi_key='fixture-only'"), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("SCHOLAR_DISABLE_FILE_CONFIG", "1")
	t.Setenv("OPENAI_API_KEY", "your-api-key")
	t.Setenv("LLM_API_KEY", "")
	if cfg, err := LoadLLMConfig(); err == nil || cfg.APIKey != "" {
		t.Fatal("local configuration was used")
	}
}

func TestStandaloneConfigSearch(t *testing.T) {
	dir := t.TempDir()
	t.Chdir(dir)
	t.Setenv("OPENAI_API_KEY", "")
	t.Setenv("LLM_API_KEY", "")
	t.Setenv("OPENAI_MODEL_NAME", "")
	t.Setenv("LLM_MODEL_NAME", "")
	writeConfig := func(path, model string) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte("[llm]\nmodel='"+model+"'\napi_key='fixture-only'"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	writeConfig("config/config-template.toml", "template")
	if cfg, err := ResolveLLMConfig(true); err != nil || cfg.Model != "template" {
		t.Fatal("expected template fallback")
	}
	writeConfig("config/config.toml", "local")
	if cfg, err := ResolveLLMConfig(true); err != nil || cfg.Model != "local" {
		t.Fatal("expected local configuration")
	}
	t.Setenv("LLM_MODEL_NAME", "override")
	if cfg, err := ResolveLLMConfig(true); err != nil || cfg.Model != "override" {
		t.Fatal("expected environment override")
	}
}
