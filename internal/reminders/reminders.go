// Package reminders delivers the reminders people set on saved messages.
package reminders

import (
	"context"
	"encoding/json"
	"log"
	"time"

	"github.com/koree/korechat/internal/store"
)

// Notifier sends a raw line to the browser sessions of a network and returns
// how many received it.
type Notifier func(networkID, line string) int

// Pusher sends a reminder to a person's devices when no page is open to show
// it, and says whether a device was reached.
type Pusher func(userID string, it *store.SavedItem) bool

// Line is the notice a page turns into a notification.
func Line(it *store.SavedItem) string {
	b, _ := json.Marshal(map[string]interface{}{
		"id": it.ID, "target": it.Target, "msgid": it.MsgID, "nick": it.Nick, "text": it.Text,
	})
	return ":*bnc* NOTICE * :reminder:" + string(b)
}

// Deliver sends every due reminder once. A reminder with nobody connected to
// receive it stays due and is tried again, so it is not lost while away.
// It returns how many were delivered.
func Deliver(db *store.DB, notify Notifier, push Pusher, now time.Time) int {
	due, err := db.DueReminders(now, 100)
	if err != nil {
		log.Printf("reminders: %v", err)
		return 0
	}
	sent := 0
	for _, d := range due {
		if notify(d.Item.NetworkID, Line(d.Item)) == 0 {
			// Nobody has a page open: try the person's other devices.
			if push == nil || !push(d.UserID, d.Item) {
				continue
			}
		}
		if err := db.MarkReminded(d.Item.ID, now); err != nil {
			log.Printf("reminders: mark %d: %v", d.Item.ID, err)
			continue
		}
		sent++
	}
	return sent
}

// Run delivers due reminders every interval until ctx ends.
func Run(ctx context.Context, db *store.DB, notify Notifier, push Pusher, every time.Duration) {
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			Deliver(db, notify, push, time.Now())
		}
	}
}
