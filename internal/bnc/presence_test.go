package bnc

import (
	"testing"
	"time"
)

func TestPresenceFromISONAndMonitorReplies(t *testing.T) {
	var p presence
	now := time.Now()
	p.noteISON("ISON bob")
	p.noteISON("ISON carol dave")
	p.handle("303", "bob", now) // answers the first ISON
	if on, known := p.lookup("BOB", now); !on || !known {
		t.Errorf("bob = %v %v, want online", on, known)
	}
	if _, known := p.lookup("carol", now); known {
		t.Error("carol is known before her ISON was answered")
	}
	p.handle("303", "dave", now) // carol did not answer: offline
	if on, known := p.lookup("carol", now); on || !known {
		t.Errorf("carol = %v %v, want known offline", on, known)
	}
	if on, _ := p.lookup("dave", now); !on {
		t.Error("dave should be online")
	}
	p.handle("731", "bob", now)
	if on, known := p.lookup("bob", now); on || !known {
		t.Errorf("bob after MONOFFLINE = %v %v", on, known)
	}
	p.handle("730", "bob!u@h,erin!u@h", now)
	if on, _ := p.lookup("erin", now); !on {
		t.Error("erin should be online after MONONLINE")
	}
	if _, known := p.lookup("bob", now.Add(presenceMaxAge+time.Second)); known {
		t.Error("an old answer is still trusted")
	}
	p.reset()
	if _, known := p.lookup("bob", now); known {
		t.Error("presence survived a reset")
	}
}

func TestPresenceEmptyISONReplyMarksAskedNicksOffline(t *testing.T) {
	var p presence
	now := time.Now()
	p.noteISON("ISON zed")
	p.handle("303", "", now)
	if on, known := p.lookup("zed", now); on || !known {
		t.Errorf("zed = %v %v", on, known)
	}
}

// The replies are read from whole lines as the connection sees them.
func TestPresenceIsLearnedFromRawLines(t *testing.T) {
	c := pushConn("alice")
	c.presence.noteISON("ISON bob carol")
	c.intercept(":irc.example.net 303 alice :bob")
	if on, known := c.presence.lookup("bob", time.Now()); !on || !known {
		t.Errorf("bob = %v %v", on, known)
	}
	if on, known := c.presence.lookup("carol", time.Now()); on || !known {
		t.Errorf("carol = %v %v, want known offline", on, known)
	}
	c.intercept("@time=2026-12-07T12:00:00.000Z :irc.example.net 730 alice :dave!d@h,erin!e@h")
	if on, _ := c.presence.lookup("erin", time.Now()); !on {
		t.Error("erin should be online from MONONLINE")
	}
	c.intercept(":irc.example.net 731 alice :dave")
	if on, known := c.presence.lookup("dave", time.Now()); on || !known {
		t.Errorf("dave = %v %v after MONOFFLINE", on, known)
	}
}
