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
