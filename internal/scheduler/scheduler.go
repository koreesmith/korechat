// Package scheduler sends the messages people wrote now to go out later. The
// bouncer stays connected, so they go out with no browser open.
package scheduler

import (
	"context"
	"fmt"
	"log"
	"strings"
	"time"

	"github.com/koree/korechat/internal/networks"
	"github.com/koree/korechat/internal/store"
)

const (
	// missedGrace: a message found this much past its time on first look was
	// missed during downtime rather than just picked up on the next tick.
	missedGrace = 2 * time.Minute
	// retryEvery and maxAttempts: with the network down at the due time, try
	// about once a minute for 15 minutes, then say it was not sent.
	retryEvery  = time.Minute
	maxAttempts = 15
	// waitEvery is how often a message held for someone is checked.
	waitEvery = 30 * time.Second
	batch     = 100
)

// Store is what the sender needs from the database.
type Store interface {
	DueScheduled(now time.Time, limit int) ([]*store.Scheduled, error)
	ClaimScheduled(id int64) (bool, error)
	ReleaseScheduled(id int64, retryAt time.Time, note string, countAttempt bool) error
	FinishScheduled(id int64, status, note string, now time.Time) error
	ResetStuckScheduled() error
	PurgeScheduled(now time.Time) error
	SchedulePolicy(userID string) (string, error)
}

// Network is the bouncer, as far as the sender needs it.
type Network interface {
	NetworkStatus(networkID string) networks.Status
	Send(networkID, line string)
	NickPresence(networkID, nick string) (online, known bool)
	ProbeNick(networkID, nick string)
}

// Notify tells a person a message could not be sent. May be nil.
type Notify func(userID string, m *store.Scheduled, text string)

// Sender sends due messages.
type Sender struct {
	db     Store
	net    Network
	notify Notify
}

func New(db Store, net Network, notify Notify) *Sender {
	return &Sender{db: db, net: net, notify: notify}
}

// Run checks for due messages every interval until ctx ends.
func (s *Sender) Run(ctx context.Context, interval time.Duration) {
	if err := s.db.ResetStuckScheduled(); err != nil {
		log.Printf("scheduler: %v", err)
	}
	t := time.NewTicker(interval)
	defer t.Stop()
	for {
		s.Tick(time.Now())
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// Line is the IRC line that sends a message.
func Line(m *store.Scheduled) string {
	if m.Action {
		return "PRIVMSG " + m.Target + " :\x01ACTION " + m.Text + "\x01"
	}
	return "PRIVMSG " + m.Target + " :" + m.Text
}

func isChannel(t string) bool { return t != "" && strings.ContainsRune("#&!+", rune(t[0])) }

// Tick handles everything due at now.
func (s *Sender) Tick(now time.Time) {
	if err := s.db.PurgeScheduled(now); err != nil {
		log.Printf("scheduler: purge: %v", err)
	}
	due, err := s.db.DueScheduled(now, batch)
	if err != nil {
		log.Printf("scheduler: %v", err)
		return
	}
	for _, m := range due {
		if ok, err := s.db.ClaimScheduled(m.ID); err != nil || !ok {
			continue
		}
		s.handle(m, now)
	}
}

func (s *Sender) fail(m *store.Scheduled, now time.Time, why string) {
	_ = s.db.FinishScheduled(m.ID, "failed", why, now)
	if s.notify != nil {
		s.notify(m.UserID, m, why)
	}
}

func (s *Sender) handle(m *store.Scheduled, now time.Time) {
	// Found long after its time on the first look: the server was not running.
	if !m.WhenBack && m.Attempts == 0 && m.RetryAt == nil && now.Sub(m.DueAt) > missedGrace {
		policy, _ := s.db.SchedulePolicy(m.UserID)
		if policy != "send" {
			_ = s.db.FinishScheduled(m.ID, "missed", "The server was not running at the time this was due. Send it now, change it, or cancel it.", now)
			return
		}
	}
	// Held until the other person is back (direct messages).
	if m.WhenBack && !isChannel(m.Target) {
		pastLatest := m.LatestAt != nil && !now.Before(*m.LatestAt)
		online, known := s.net.NickPresence(m.NetworkID, m.Target)
		switch {
		case pastLatest && m.OnLatest == "drop" && !(known && online):
			_ = s.db.FinishScheduled(m.ID, "dropped", m.Target+" did not come back by "+m.LatestAt.UTC().Format("15:04 MST")+", so it was not sent.", now)
			return
		case pastLatest || (known && online):
			// go on and send
		default:
			if s.net.NetworkStatus(m.NetworkID) == networks.StatusConnected {
				s.net.ProbeNick(m.NetworkID, m.Target)
			}
			_ = s.db.ReleaseScheduled(m.ID, now.Add(waitEvery), "Waiting for "+m.Target+" to come online.", false)
			return
		}
	}
	if s.net.NetworkStatus(m.NetworkID) != networks.StatusConnected {
		if m.Attempts+1 >= maxAttempts {
			s.fail(m, now, fmt.Sprintf("Not sent: the network was not connected for %d minutes.", int(retryEvery*maxAttempts/time.Minute)))
			return
		}
		_ = s.db.ReleaseScheduled(m.ID, now.Add(retryEvery), "The network is not connected; trying again.", true)
		return
	}
	s.net.Send(m.NetworkID, Line(m))
	_ = s.db.FinishScheduled(m.ID, "sent", "", now)
}
