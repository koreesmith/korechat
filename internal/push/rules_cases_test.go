package push

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"
)

// The same cases run against the page's rules (frontend/test/notifyRules.test.js),
// so the two cannot drift apart.
type ruleCase struct {
	Name    string          `json:"name"`
	Prefs   json.RawMessage `json:"prefs"`
	Net     string          `json:"net"`
	Window  string          `json:"window"`
	DM      bool            `json:"dm"`
	Mention bool            `json:"mention"`
	Text    string          `json:"text"`
	Time    string          `json:"time"`
	Want    bool            `json:"want"`
}

func TestRulesMatchTheSharedCases(t *testing.T) {
	raw, err := os.ReadFile("testdata/notify_rules.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []ruleCase
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	if len(cases) < 40 {
		t.Fatalf("only %d cases", len(cases))
	}
	for _, c := range cases {
		hm := strings.Split(c.Time, ":")
		h, m := atoi(hm[0]), atoi(hm[1])
		now := time.Date(2026, 4, 20, h, m, 0, 0, time.UTC)
		p := ParsePrefs(string(c.Prefs))
		if got := p.Wants(c.Net, c.Window, c.DM, c.Mention, c.Text, now); got != c.Want {
			t.Errorf("%s: Wants = %v, want %v", c.Name, got, c.Want)
		}
	}
}

func atoi(s string) int {
	n := 0
	for _, c := range s {
		n = n*10 + int(c-'0')
	}
	return n
}

func TestKeywordsAreWholeWordsAndCaseBlind(t *testing.T) {
	for _, tc := range []struct {
		text, word string
		want       bool
	}{
		{"the Deploy is done", "deploy", true},
		{"redeploy", "deploy", false},
		{"deploy-me", "deploy", false}, // a dash is part of a word, as for nicks
		{"(deploy)", "deploy", true},
		{"anything", "", false},
		{"", "x", false},
		{"c++ rocks", "c++", true},
	} {
		if got := ContainsWord(tc.text, tc.word); got != tc.want {
			t.Errorf("ContainsWord(%q, %q) = %v, want %v", tc.text, tc.word, got, tc.want)
		}
	}
}
