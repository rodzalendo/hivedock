package store

import (
	"fmt"
	"testing"
)

func TestActivityLogKeepsRealHistoryUnderLoginSpam(t *testing.T) {
	s, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if err := s.AddActivity(Activity{Action: "stack.up", Target: "jellyfin", User: "me"}); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < failedLoginKeep+50; i++ {
		if err := s.AddActivity(Activity{Action: ActionLoginFailed, IP: fmt.Sprint(i)}); err != nil {
			t.Fatal(err)
		}
	}
	all, err := s.ListActivity(10_000)
	if err != nil {
		t.Fatal(err)
	}
	if len(all) != failedLoginKeep+1 {
		t.Fatalf("%d entries, want %d", len(all), failedLoginKeep+1)
	}
	if all[0].IP != fmt.Sprint(failedLoginKeep+49) || all[len(all)-1].Target != "jellyfin" {
		t.Errorf("newest = %+v, oldest = %+v", all[0], all[len(all)-1])
	}
}
