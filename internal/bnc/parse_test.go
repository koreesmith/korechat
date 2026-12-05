package bnc

import (
	"testing"
	"time"
)

func TestParseTimeTag(t *testing.T) {
	want := time.Date(2026, 4, 18, 10, 0, 0, 500_000_000, time.UTC)
	cases := []struct {
		name, line string
		want       time.Time
	}{
		{"fractional", "@time=2026-04-18T10:00:00.500Z :a PRIVMSG #c :x", want},
		{"no fraction", "@time=2026-04-18T10:00:00Z :a PRIVMSG #c :x", want.Add(-500 * time.Millisecond)},
		{"among other tags", "@msgid=abc;time=2026-04-18T10:00:00.500Z;batch=1 :a PRIVMSG #c :x", want},
		{"offset normalised to UTC", "@time=2026-04-18T05:00:00.500-05:00 :a PRIVMSG #c :x", want},
		{"no tags", ":a PRIVMSG #c :x", time.Time{}},
		{"tags without time", "@msgid=abc :a PRIVMSG #c :x", time.Time{}},
		{"unparseable time", "@time=yesterday :a PRIVMSG #c :x", time.Time{}},
		{"tag block only", "@time=2026-04-18T10:00:00Z", time.Time{}},
		{"empty", "", time.Time{}},
	}
	for _, tc := range cases {
		if got := parseTimeTag(tc.line); !got.Equal(tc.want) {
			t.Errorf("%s: parseTimeTag = %v, want %v", tc.name, got, tc.want)
		}
	}
}

func TestChannelFromLineTable(t *testing.T) {
	cases := []struct{ name, line, want string }{
		{"privmsg", ":bob!b@h PRIVMSG #chan :hi", "#chan"},
		{"notice", ":bob!b@h NOTICE #chan :hi", "#chan"},
		{"tagged privmsg", "@time=2026-01-01T00:00:00Z;msgid=x :bob!b@h PRIVMSG #chan :hi", "#chan"},
		{"join with colon", ":bob!b@h JOIN :#chan", "#chan"},
		{"join", ":bob!b@h JOIN #chan", "#chan"},
		{"part", ":bob!b@h PART #chan :bye", "#chan"},
		{"kick", ":op!o@h KICK #chan bob :out", "#chan"},
		{"topic", ":bob!b@h TOPIC #chan :new topic", "#chan"},
		{"channel mode", ":op!o@h MODE #chan +o bob", "#chan"},
		{"user mode", ":alice MODE alice :+i", ""},
		{"names reply", ":irc.test 353 alice = #chan :alice @bob", "#chan"},
		{"end of names", ":irc.test 366 alice #chan :End of /NAMES list.", "#chan"},
		{"dm", ":bob!b@h PRIVMSG alice :hi", ""},
		{"quit", ":bob!b@h QUIT :bye", ""},
		{"nick change", ":bob!b@h NICK :robert", ""},
		{"numeric without channel", ":irc.test 001 alice :Welcome", ""},
		{"tag block only", "@time=2026-01-01T00:00:00Z", ""},
		{"too short", "PING :x", ""},
		{"empty", "", ""},
	}
	for _, tc := range cases {
		if got := channelFromLine(tc.line); got != tc.want {
			t.Errorf("%s: channelFromLine(%q) = %q, want %q", tc.name, tc.line, got, tc.want)
		}
	}
}
