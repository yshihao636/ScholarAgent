package agent

import (
	"context"
	"strings"
	"testing"

	"github.com/cloudwego/eino/compose"
)

func TestChatCodeGenerationDoesNotClaimExecution(t *testing.T) {
	chain := func(output string) compose.Runnable[string, string] {
		c := compose.NewChain[string, string]().AppendLambda(compose.InvokableLambda(func(context.Context, string) (string, error) { return output, nil }))
		r, err := c.Compile(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	a := ChatAgent{EinoChain: chain("[CODE_EXECUTION_REQUIRED]"), Coder: &CoderAgent{CodeOnlyChain: chain("print(123)")}}
	out, err := a.Answer(t.Context(), "generate code")
	if err != nil || !strings.Contains(out, "print(123)") || strings.Contains(out, "已自动在沙箱中运行") || !strings.Contains(out, "未执行") {
		t.Fatalf("%v %s", err, out)
	}
}
