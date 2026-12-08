package logging

import (
	"fmt"
	"testing"
	"time"
)

func win(name string, count, mentions, replies int, ago time.Duration) *DigestWindow {
	return &DigestWindow{NetworkID: "n1", Name: name, Target: name, Count: count, Mentions: mentions, Replies: replies,
		Latest: &DigestLine{Nick: "x", Text: "t", Time: time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC).Add(-ago)}}
}

func names(d Digest) []string {
	out := []string{}
	for _, p := range d.Places {
		out = append(out, p.Name)
	}
	return out
}

func TestDigestOrder(t *testing.T) {
	ws := []*DigestWindow{
		win("#big", 50, 0, 0, time.Minute),
		win("#small", 2, 0, 0, time.Minute),
		win("bob", 3, 3, 0, time.Minute),
		win("carol", 9, 9, 0, time.Minute),
		win("#ping", 4, 2, 0, time.Minute),
		win("#pingmore", 4, 5, 0, time.Minute),
		win("#thread", 6, 0, 1, time.Minute),
		win("#same1", 5, 0, 0, 2*time.Hour),
		win("#same2", 5, 0, 0, time.Minute),
		win("#none", 0, 0, 0, time.Minute),
	}
	got := names(BuildDigest(ws, DigestOptions{}))
	want := []string{"#pingmore", "#ping", "#thread", "carol", "bob", "#big", "#same2", "#same1", "#small"}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Errorf("order\n got %v\nwant %v", got, want)
	}
}

func TestDigestKindsAndMutedWindows(t *testing.T) {
	silenced := func(_, n string) bool { return n == "#muted" || n == "#mutedping" || n == "mutedbob" }
	ws := []*DigestWindow{
		win("#muted", 9, 0, 0, time.Minute), win("#mutedping", 9, 1, 0, time.Minute),
		win("mutedbob", 3, 3, 0, time.Minute), win("#open", 1, 0, 0, time.Minute), win("bob", 1, 1, 0, time.Minute),
	}
	d := BuildDigest(ws, DigestOptions{Silenced: silenced})
	if fmt.Sprint(names(d)) != "[#mutedping bob #open]" {
		t.Errorf("places = %v", names(d))
	}
	kinds := []string{}
	for _, p := range d.Places {
		kinds = append(kinds, p.Kind)
	}
	if fmt.Sprint(kinds) != "[mention dm channel]" {
		t.Errorf("kinds = %v", kinds)
	}
}

func TestDigestCapAndTotal(t *testing.T) {
	var ws []*DigestWindow
	for i := 0; i < 25; i++ {
		ws = append(ws, win(fmt.Sprintf("#c%02d", i), 25-i, 0, 0, time.Minute))
	}
	d := BuildDigest(ws, DigestOptions{})
	if len(d.Places) != DigestPlaces || d.Total != 25 || d.Places[0].Name != "#c00" {
		t.Errorf("default cap: %d places of %d, first %s", len(d.Places), d.Total, d.Places[0].Name)
	}
	if d := BuildDigest(ws, DigestOptions{Limit: 3}); len(d.Places) != 3 {
		t.Errorf("limit 3 gave %d", len(d.Places))
	}
	if d := BuildDigest(ws, DigestOptions{All: true}); len(d.Places) != 25 {
		t.Errorf("all gave %d", len(d.Places))
	}
	if d := BuildDigest(nil, DigestOptions{}); d.Places == nil || d.Total != 0 {
		t.Errorf("empty digest = %+v (places must be a list, not null)", d)
	}
}

func TestClipKeepsExcerptsShort(t *testing.T) {
	if got := clip("  a   b \n c ", 120); got != "a b c" {
		t.Errorf("whitespace: %q", got)
	}
	long := ""
	for i := 0; i < 300; i++ {
		long += "é"
	}
	if got := clip(long, 120); len([]rune(got)) != 121 || got[len(got)-3:] != "…" {
		t.Errorf("clipped to %d runes", len([]rune(got)))
	}
}
