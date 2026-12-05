package logging

import "testing"

func TestParseModification(t *testing.T) {
	cases := []struct {
		name, line string
		want       *modification
	}{
		{"edit", "@+draft/edit=m1;time=2026-01-01T00:00:00Z :bob!b@h PRIVMSG #c :fixed text", &modification{MsgID: "m1", Nick: "bob", Text: "fixed text"}},
		{"redact", ":bob!b@h REDACT #c m1 :spam", &modification{Redact: true, MsgID: "m1", Nick: "bob"}},
		{"redact without reason", "@time=2026-01-01T00:00:00Z :op!o@h REDACT #c m9", &modification{Redact: true, MsgID: "m9", Nick: "op"}},
		{"plain message", "@msgid=1 :bob!b@h PRIVMSG #c :hi", nil},
		{"empty edit", "@+draft/edit=m1 :bob!b@h PRIVMSG #c :", nil},
		{"redact missing id", ":bob!b@h REDACT #c", nil},
		{"server prefix", "@+draft/edit=m1 :*bnc*!x@y PRIVMSG #c :x", nil},
	}
	for _, c := range cases {
		got := parseModification(c.line)
		if (got == nil) != (c.want == nil) || (got != nil && *got != *c.want) {
			t.Errorf("%s: got %+v, want %+v", c.name, got, c.want)
		}
	}
}
