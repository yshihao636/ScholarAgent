package store

import (
	"testing"

	"scholar-agent-backend/internal/models"
)

func TestBoundedFIFO(t *testing.T) {
	s := NewBoundedMemoryPlanStore(2)
	for _, id := range []string{"a", "b", "a", "c"} {
		if err := s.SavePlan(&models.PlanGraph{ID: id}); err != nil {
			t.Fatal(err)
		}
		if err := s.AppendEvent(id, models.PlanEvent{}); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.GetPlan("a"); err == nil || len(s.events) != 2 || s.events["a"] != nil || len(s.events["b"]) != 1 {
		t.Fatal("FIFO eviction did not include history")
	}
}
