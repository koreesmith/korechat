package bnc

import "testing"

func TestRedactForLog(t *testing.T) {
	for _, c := range []struct{ in, want string }{
		{"PASS hunter2", "PASS <redacted>"},
		{"pass hunter2", "pass <redacted>"},
		{"OPER admin hunter2", "OPER <redacted>"},
		{"NS identify hunter2", "NS <redacted>"},
		{"ns IDENTIFY hunter2", "ns <redacted>"},
		{"CS op #chan", "CS <redacted>"},
		{"NICKSERV identify hunter2", "NICKSERV <redacted>"},
		{"SQUERY NickServ :identify hunter2", "SQUERY <redacted>"},
		{"AUTHENTICATE dGVzdA==", "AUTHENTICATE <redacted>"},
		{"AUTHENTICATE PLAIN", "AUTHENTICATE PLAIN"},
		{"AUTHENTICATE +", "AUTHENTICATE +"},
		{"PRIVMSG NickServ :identify hunter2", "PRIVMSG NickServ :<redacted>"},
		{"@+draft/reply=x PRIVMSG NickServ :IDENTIFY hunter2", "PRIVMSG NickServ :<redacted>"},
		{"NOTICE ChanServ :register #x pw", "NOTICE ChanServ :<redacted>"},
		{"PRIVMSG alice :hello there", "PRIVMSG alice :hello there"},     // an ordinary person
		{"PRIVMSG alice :identify hunter2", "PRIVMSG alice :<redacted>"}, // the existing rule: looks like a login
		{"PRIVMSG #chan :ns identify in a channel", "PRIVMSG #chan :ns identify in a channel"},
		{"JOIN #chan", "JOIN #chan"},
		{"CLONES 2", "CLONES 2"},
		{"", ""},
	} {
		if got := redactForLog(c.in); got != c.want {
			t.Errorf("redactForLog(%q) = %q, want %q", c.in, got, c.want)
		}
	}
}
