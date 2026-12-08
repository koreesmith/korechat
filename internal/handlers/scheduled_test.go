package handlers

import (
	"strings"
	"testing"
	"time"
)

func TestScheduledRequestsAreChecked(t *testing.T) {
	now := time.Date(2026, 12, 7, 9, 0, 0, 0, time.UTC)
	later := now.Add(time.Hour)
	ok := func() scheduledReq { return scheduledReq{NetworkID: "n", Target: "#go", Text: "hi", DueAt: later} }
	tests := []struct {
		name string
		edit func(*scheduledReq)
		want string // part of the refusal, "" for accepted
	}{
		{"plain", func(r *scheduledReq) {}, ""},
		{"an action", func(r *scheduledReq) { r.Action = true }, ""},
		{"blank", func(r *scheduledReq) { r.Text = "  " }, "write a message"},
		{"two lines", func(r *scheduledReq) { r.Text = "a\nb" }, "single line"},
		{"too long", func(r *scheduledReq) { r.Text = strings.Repeat("x", 401) }, "too long"},
		{"a slash command", func(r *scheduledReq) { r.Text = "/join #x" }, "only plain messages and /me"},
		{"a message that starts with a slash", func(r *scheduledReq) { r.Text = "//shrug" }, ""},
		{"no target", func(r *scheduledReq) { r.Target = "" }, "channel or a nick"},
		{"a target with a space", func(r *scheduledReq) { r.Target = "bob smith" }, "channel or a nick"},
		{"two targets", func(r *scheduledReq) { r.Target = "#a,#b" }, "channel or a nick"},
		{"no time", func(r *scheduledReq) { r.DueAt = time.Time{} }, "choose when"},
		{"in the past", func(r *scheduledReq) { r.DueAt = now.Add(-time.Hour) }, "already passed"},
		{"a few seconds ago is fine", func(r *scheduledReq) { r.DueAt = now.Add(-20 * time.Second) }, ""},
		{"too far ahead", func(r *scheduledReq) { r.DueAt = now.Add(91 * 24 * time.Hour) }, "90 days"},
		{"89 days is fine", func(r *scheduledReq) { r.DueAt = now.Add(89 * 24 * time.Hour) }, ""},
		{"bad on_latest", func(r *scheduledReq) { r.OnLatest = "maybe" }, "send or drop"},
		{"hold in a channel", func(r *scheduledReq) { r.WhenBack = true; l := later.Add(time.Hour); r.LatestAt = &l }, "only works for direct"},
		{"hold with no latest time", func(r *scheduledReq) { r.Target = "bob"; r.WhenBack = true }, "latest time"},
		{"hold with latest before due", func(r *scheduledReq) { r.Target = "bob"; r.WhenBack = true; l := later.Add(-time.Minute); r.LatestAt = &l }, "latest time"},
		{"hold fine", func(r *scheduledReq) { r.Target = "bob"; r.WhenBack = true; l := later.Add(time.Hour); r.LatestAt = &l; r.OnLatest = "drop" }, ""},
	}
	for _, tc := range tests {
		r := ok()
		tc.edit(&r)
		m, why := r.check(now)
		if tc.want == "" && why != "" || tc.want != "" && !strings.Contains(why, tc.want) {
			t.Errorf("%s: refusal %q, want %q", tc.name, why, tc.want)
		}
		if tc.want == "" && m == nil {
			t.Errorf("%s: nothing to store", tc.name)
		}
	}
	r := ok()
	r.Text = "//shrug"
	if m, _ := r.check(now); m.Text != "/shrug" {
		t.Errorf("a doubled slash should send one: %q", m.Text)
	}
	r = ok()
	r.LatestAt = &later // ignored unless the message is held for someone
	if m, _ := r.check(now); m.LatestAt != nil {
		t.Error("a latest time was kept on a message that is not held")
	}
}
