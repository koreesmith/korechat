package push

import (
	"encoding/json"
	"strings"
	"time"
)

// Prefs are a device's notification settings, as the page keeps them. The page
// sends them with the subscription and again whenever they change, so the
// rules apply when the page is closed. They mirror notifyRules.js.
type Prefs struct {
	Mentions *bool               `json:"mentions"` // on unless false
	DMs      *bool               `json:"dms"`      // on unless false
	DNDUntil int64               `json:"dndUntil"` // milliseconds since the epoch
	Quiet    *Quiet              `json:"quiet"`
	Levels   map[string]string   `json:"levels"` // "netId::window" -> all | mentions | none
	Muted    map[string][]string `json:"muted"`  // netId -> muted windows
	TZ       string              `json:"tz"`     // IANA name, for quiet hours
}

// Quiet is a repeating daily quiet period, such as 22:00 to 07:00.
type Quiet struct {
	Enabled bool   `json:"enabled"`
	Start   string `json:"start"`
	End     string `json:"end"`
}

// ParsePrefs reads what the page sent. Anything unreadable gives the
// defaults (mentions and direct messages on).
func ParsePrefs(raw string) Prefs {
	var p Prefs
	_ = json.Unmarshal([]byte(raw), &p)
	return p
}

func minutes(hhmm string) (int, bool) {
	var h, m int
	if len(hhmm) < 4 || len(hhmm) > 5 {
		return 0, false
	}
	parts := strings.Split(hhmm, ":")
	if len(parts) != 2 {
		return 0, false
	}
	for i, s := range parts {
		n := 0
		if s == "" || len(s) > 2 {
			return 0, false
		}
		for _, c := range s {
			if c < '0' || c > '9' {
				return 0, false
			}
			n = n*10 + int(c-'0')
		}
		if i == 0 {
			h = n
		} else {
			m = n
		}
	}
	if h > 23 || m > 59 {
		return 0, false
	}
	return h*60 + m, true
}

func (p Prefs) location() *time.Location {
	if p.TZ != "" {
		if loc, err := time.LoadLocation(p.TZ); err == nil {
			return loc
		}
	}
	return time.UTC
}

// QuietNow is true inside the daily quiet hours. A range such as 22:00 to
// 07:00 crosses midnight.
func (p Prefs) QuietNow(now time.Time) bool {
	q := p.Quiet
	if q == nil || !q.Enabled {
		return false
	}
	a, okA := minutes(q.Start)
	b, okB := minutes(q.End)
	if !okA || !okB || a == b {
		return false
	}
	local := now.In(p.location())
	t := local.Hour()*60 + local.Minute()
	if a < b {
		return t >= a && t < b
	}
	return t >= a || t < b
}

// Paused is true while do-not-disturb or quiet hours are on.
func (p Prefs) Paused(now time.Time) bool {
	return p.DNDUntil > now.UnixMilli() || p.QuietNow(now)
}

func isOn(b *bool) bool { return b == nil || *b }

// level is what the person wants from a window: a muted window is none; an
// explicit choice wins; otherwise direct messages notify for every message
// and channels only for mentions.
func (p Prefs) level(netID, window string, dm bool) string {
	for _, m := range p.Muted[netID] {
		if strings.EqualFold(m, window) {
			return "none"
		}
	}
	key := strings.ToLower(netID + "::" + window)
	for k, v := range p.Levels {
		if strings.ToLower(k) == key && (v == "all" || v == "mentions" || v == "none") {
			return v
		}
	}
	if dm {
		return "all"
	}
	return "mentions"
}

// Wants decides whether a message should be pushed to a device with these
// settings. It is notifyRules.js shouldNotify without the "tab is in front"
// test, because a push is only sent when no page is open.
func (p Prefs) Wants(netID, window string, dm, mention bool, now time.Time) bool {
	if p.Paused(now) {
		return false
	}
	lv := p.level(netID, window, dm)
	if lv == "none" {
		return false
	}
	if dm && !isOn(p.DMs) {
		return false
	}
	if lv == "all" {
		return true
	}
	return mention && (dm || isOn(p.Mentions))
}
