package logging

import (
	"testing"
	"time"
)

func TestParseReaction(t *testing.T) {
	own := "alice"
	cases := []struct {
		name, line string
		want       *parsedReaction
	}{
		{"channel", "@+draft/react=🎉;+draft/reply=m1;time=2026-01-02T03:04:05.000Z :bob!b@h TAGMSG #Chat",
			&parsedReaction{Reaction: Reaction{MsgID: "m1", Nick: "bob", Emoji: "🎉"}, Window: "#chat"}},
		{"unreact", "@+draft/unreact=👍;+draft/reply=m1 :bob!b@h TAGMSG #chat",
			&parsedReaction{Reaction: Reaction{MsgID: "m1", Nick: "bob", Emoji: "👍"}, Window: "#chat", Remove: true}},
		{"dm from them", "@+draft/react=❤️;+draft/reply=m2 :Bob!b@h TAGMSG alice",
			&parsedReaction{Reaction: Reaction{MsgID: "m2", Nick: "Bob", Emoji: "❤️"}, Window: "bob"}},
		{"dm from me", "@+draft/react=❤️;+draft/reply=m2 :alice!a@h TAGMSG Bob",
			&parsedReaction{Reaction: Reaction{MsgID: "m2", Nick: "alice", Emoji: "❤️"}, Window: "bob"}},
		{"escaped value", `@+draft/react=a\sb;+draft/reply=m3 :bob!b@h TAGMSG #c`,
			&parsedReaction{Reaction: Reaction{MsgID: "m3", Nick: "bob", Emoji: "a b"}, Window: "#c"}},
		{"typing is not a reaction", "@+typing=active :bob!b@h TAGMSG #c", nil},
		{"no parent", "@+draft/react=🎉 :bob!b@h TAGMSG #c", nil},
		{"not a tagmsg", "@+draft/react=🎉;+draft/reply=m1 :bob!b@h PRIVMSG #c :hi", nil},
		{"no tags", ":bob!b@h TAGMSG #c", nil},
		{"server prefix", "@+draft/react=🎉;+draft/reply=m1 :*bnc*!x@y TAGMSG #c", nil},
		{"oversized", "@+draft/react=" + string(make([]byte, 100)) + ";+draft/reply=m1 :bob!b@h TAGMSG #c", nil},
	}
	for _, c := range cases {
		got := parseReaction(c.line, own, looksLikeChannel)
		if c.want == nil {
			if got != nil {
				t.Errorf("%s: got %+v, want nil", c.name, got)
			}
			continue
		}
		if got == nil {
			t.Errorf("%s: got nil", c.name)
			continue
		}
		if got.Reaction != c.want.Reaction || got.Window != c.want.Window || got.Remove != c.want.Remove {
			t.Errorf("%s: got %+v, want %+v", c.name, got, c.want)
		}
	}
	got := parseReaction("@+draft/react=🎉;+draft/reply=m1;time=2026-01-02T03:04:05.000Z :bob!b@h TAGMSG #c", own, looksLikeChannel)
	if !got.At.Equal(time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)) {
		t.Errorf("server time not used: %v", got.At)
	}
}
