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

func TestParseIRCLineTable(t *testing.T) {
	ts := time.Date(2026, 4, 18, 10, 0, 0, 0, time.UTC)
	cases := []struct {
		name, raw                string
		wantNil                  bool
		typ, channel, nick, text string
		wantTime                 time.Time
	}{
		{name: "channel privmsg", raw: "@time=2026-04-18T10:00:00Z :bob!b@h PRIVMSG #c :hi there",
			typ: "PRIVMSG", channel: "#c", nick: "bob", text: "hi there", wantTime: ts},
		{name: "notice", raw: ":svc!s@h NOTICE #c :heads up", typ: "NOTICE", channel: "#c", nick: "svc", text: "heads up"},
		{name: "join", raw: ":bob!b@h JOIN #c", typ: "JOIN", channel: "#c", nick: "bob", text: "bob joined #c"},
		{name: "part with reason", raw: ":bob!b@h PART #c :later", typ: "PART", channel: "#c", nick: "bob", text: "bob left #c (later)"},
		{name: "part without reason", raw: ":bob!b@h PART #c", typ: "PART", channel: "#c", nick: "bob", text: "bob left #c"},
		{name: "quit", raw: ":bob!b@h QUIT :Ping timeout", typ: "QUIT", channel: "", nick: "bob", text: "bob quit (Ping timeout)"},
		{name: "kick", raw: ":op!o@h KICK #c bob :out", typ: "KICK", channel: "#c", nick: "op", text: "op kicked bob: out"},
		{name: "topic", raw: ":bob!b@h TOPIC #c :hello", typ: "TOPIC", channel: "#c", nick: "bob", text: "bob set topic: hello"},
		{name: "channel mode", raw: ":op!o@h MODE #c +o bob", typ: "MODE", channel: "#c", nick: "op", text: "op set mode: #c +o bob"},
		{name: "user mode has no channel", raw: ":alice!a@h MODE alice :+i", typ: "MODE", channel: "", nick: "alice", text: "alice set mode: alice :+i"},
		{name: "dm has no channel", raw: ":bob!b@h PRIVMSG alice :psst", typ: "PRIVMSG", channel: "", nick: "bob", text: "psst"},
		{name: "bnc synthetic is skipped", raw: ":*bnc* NOTICE * :status:connected", wantNil: true},
		{name: "unlogged command", raw: ":bob!b@h NICK :robert", wantNil: true},
		{name: "numeric", raw: ":irc.test 001 alice :Welcome", wantNil: true},
		{name: "privmsg without text", raw: ":bob!b@h PRIVMSG #c", wantNil: true},
		{name: "kick without target", raw: ":op!o@h KICK #c", wantNil: true},
		{name: "tags only", raw: "@time=2026-04-18T10:00:00Z", wantNil: true},
		{name: "empty", raw: "", wantNil: true},
	}
	for _, tc := range cases {
		e := parseIRCLine(tc.raw, "net", "Net")
		if tc.wantNil {
			if e != nil {
				t.Errorf("%s: expected nil, got %+v", tc.name, e)
			}
			continue
		}
		if e == nil {
			t.Errorf("%s: unexpected nil", tc.name)
			continue
		}
		if e.Type != tc.typ || e.Channel != tc.channel || e.Nick != tc.nick || e.Text != tc.text {
			t.Errorf("%s: got type=%q channel=%q nick=%q text=%q", tc.name, e.Type, e.Channel, e.Nick, e.Text)
		}
		if !tc.wantTime.IsZero() && !e.Timestamp.Equal(tc.wantTime) {
			t.Errorf("%s: timestamp %v, want %v", tc.name, e.Timestamp, tc.wantTime)
		}
	}
}

func TestInsertWritesMsgIDAndTarget(t *testing.T) {
	e := parseIRCLine("@msgid=abc123;time=2026-04-18T10:00:00Z :bob!b@h PRIVMSG alice :psst", "net1", "Net")
	if e == nil {
		t.Fatal("line not parsed")
	}
	e.UserID = "u1"
	e.resolveTarget("alice")

	args := e.insertArgs()
	if n := strings.Count(insertSQL, "$"); n != len(args) {
		t.Fatalf("statement has %d placeholders for %d arguments", n, len(args))
	}
	for _, col := range []string{"msgid", "target"} {
		if !strings.Contains(insertSQL, col) {
			t.Errorf("insert does not write %s", col)
		}
	}
	if args[8] != "abc123" || args[9] != "bob" {
		t.Errorf("msgid/target arguments = %v / %v, want abc123 / bob", args[8], args[9])
	}
	if !strings.Contains(insertSQL, "ON CONFLICT DO NOTHING") {
		t.Error("a bare ON CONFLICT is needed so the msgid index also dedups")
	}
}
