package logging

import (
	"strings"
	"testing"
	"time"
)

func TestParseIRCLineCapturesMsgID(t *testing.T) {
	raw := "@msgid=abc123;time=2026-04-18T10:00:00.000Z :bob!u@h PRIVMSG #chan :hello"
	e := parseIRCLine(raw, "net1", "Net")
	if e == nil {
		t.Fatal("expected entry")
	}
	if e.MsgID != "abc123" {
		t.Errorf("MsgID = %q, want abc123", e.MsgID)
	}
	if e.Nick != "bob" || e.Channel != "#chan" || e.Text != "hello" {
		t.Errorf("unexpected entry %+v", e)
	}
}

func TestParseIRCLineWithoutMsgID(t *testing.T) {
	e := parseIRCLine("@time=2026-04-18T10:00:00.000Z :bob!u@h PRIVMSG #chan :hi", "n", "N")
	if e == nil {
		t.Fatal("expected entry")
	}
	if e.MsgID != "" {
		t.Errorf("MsgID = %q, want empty", e.MsgID)
	}
	e = parseIRCLine(":bob!u@h PRIVMSG #chan :hi", "n", "N")
	if e == nil || e.MsgID != "" {
		t.Errorf("untagged line should have no msgid: %+v", e)
	}
}

func TestToRawLineUsesRealMsgID(t *testing.T) {
	ts := time.Date(2026, 4, 18, 10, 0, 0, 0, time.UTC)
	e := &Entry{ID: 42, MsgID: "srv-9", Nick: "bob", Type: "PRIVMSG", Channel: "#c", Text: "yo", Timestamp: ts}
	if got := e.ToRawLine(); !strings.HasPrefix(got, "@msgid=srv-9 ") {
		t.Errorf("want real msgid, got %q", got)
	}
	e.MsgID = ""
	if got := e.ToRawLine(); !strings.HasPrefix(got, "@msgid=log-42 ") {
		t.Errorf("want log-42 fallback, got %q", got)
	}
}

func TestResolveTargetForDirectMessages(t *testing.T) {
	cases := []struct {
		name, raw, own, want string
	}{
		{"incoming", ":Bob!b@h PRIVMSG alice :hi", "alice", "bob"},
		{"outgoing echo", ":Alice!a@h PRIVMSG Bob :hi", "alice", "bob"},
		{"server notice", ":irc.test NOTICE alice :welcome", "alice", ""},
		{"channel", ":Bob!b@h PRIVMSG #c :hi", "alice", ""},
		{"quit", ":Bob!b@h QUIT :bye", "alice", ""},
	}
	for _, tc := range cases {
		e := parseIRCLine(tc.raw, "n", "N")
		if e == nil {
			t.Fatalf("%s: nil entry", tc.name)
		}
		e.resolveTarget(tc.own)
		if e.Target != tc.want {
			t.Errorf("%s: Target = %q, want %q", tc.name, e.Target, tc.want)
		}
	}
}

func TestParseIRCLineRecognisesAllChannelPrefixes(t *testing.T) {
	for _, ch := range []string{"#a", "&b", "!ABCDEc", "+d"} {
		e := parseIRCLine(":bob!b@h PRIVMSG "+ch+" :hi", "n", "N")
		if e == nil || e.Channel != ch {
			t.Errorf("channel %q not recognised: %+v", ch, e)
		}
	}
	if e := parseIRCLine(":bob!b@h PRIVMSG alice :hi", "n", "N"); e == nil || e.Channel != "" {
		t.Errorf("DM must have no channel: %+v", e)
	}
}
