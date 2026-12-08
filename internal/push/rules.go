package push

import (
	"encoding/json"
	"regexp"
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

	// Added for per-channel settings. All are optional; without them the
	// rules behave exactly as before.
	NetLevels      map[string]string   `json:"netLevels"`      // netId -> all | mentions | none, the default for its windows
	Keywords       []string            `json:"keywords"`       // words that count as a mention everywhere
	WindowKeywords map[string][]string `json:"windowKeywords"` // "netId::window" -> extra words for that window
	WindowQuiet    map[string]*Quiet   `json:"windowQuiet"`    // "netId::window" -> quiet hours for that window only
}

// Quiet is a repeating daily quiet period, such as 22:00 to 07:00. AllowDMs
// lets direct messages through while it is on.
type Quiet struct {
	Enabled  bool   `json:"enabled"`
	Start    string `json:"start"`
	End      string `json:"end"`
	AllowDMs bool   `json:"allowDMs"`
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
func (p Prefs) QuietNow(now time.Time) bool { return p.quietAt(p.Quiet, now) }

func (p Prefs) quietAt(q *Quiet, now time.Time) bool {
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

func lookup(m map[string]string, key string) (string, bool) {
	key = strings.ToLower(key)
	for k, v := range m {
		if strings.ToLower(k) == key && (v == "all" || v == "mentions" || v == "none") {
			return v, true
		}
	}
	return "", false
}

// level is what the person wants from a window. Precedence, first match wins:
// the window is muted; the window's own choice; the network's choice;
// otherwise direct messages notify for every message and channels only for
// mentions.
func (p Prefs) level(netID, window string, dm bool) string {
	for _, m := range p.Muted[netID] {
		if strings.EqualFold(m, window) {
			return "none"
		}
	}
	if v, ok := lookup(p.Levels, netID+"::"+window); ok {
		return v
	}
	if v, ok := lookup(p.NetLevels, netID); ok {
		return v
	}
	if dm {
		return "all"
	}
	return "mentions"
}

const wordChars = "A-Za-z0-9_\\[\\]\\\\`^{|}\\-"

// ContainsWord is true when text holds word as a whole word, ignoring case.
// Same rule as a nick mention, and the same as mentionsNick on the page.
func ContainsWord(text, word string) bool {
	word = strings.TrimSpace(word)
	if text == "" || word == "" {
		return false
	}
	re, err := regexp.Compile("(?i)(?:^|[^" + wordChars + "])" + regexp.QuoteMeta(word) + "(?:[^" + wordChars + "]|$)")
	return err == nil && re.MatchString(text)
}

// keywordHit is true when the text holds one of the global keywords or one of
// the extra words for this window.
func (p Prefs) keywordHit(netID, window, text string) bool {
	if text == "" {
		return false
	}
	for _, w := range p.Keywords {
		if ContainsWord(text, w) {
			return true
		}
	}
	key := strings.ToLower(netID + "::" + window)
	for k, list := range p.WindowKeywords {
		if strings.ToLower(k) != key {
			continue
		}
		for _, w := range list {
			if ContainsWord(text, w) {
				return true
			}
		}
	}
	return false
}

func (p Prefs) windowQuiet(netID, window string) *Quiet {
	key := strings.ToLower(netID + "::" + window)
	for k, q := range p.WindowQuiet {
		if strings.ToLower(k) == key {
			return q
		}
	}
	return nil
}

// Wants decides whether a message should be pushed to a device with these
// settings. It is notifyRules.js shouldNotify without the "tab is in front"
// test, because a push is only sent when no page is open. The order, which
// the page repeats:
//
//  1. a pause (do not disturb) stops everything;
//  2. the level for the window (see level); none stops everything;
//  3. the master switch for direct messages;
//  4. quiet hours, everywhere or for this window, stop everything except
//     direct messages when the person allowed those;
//  5. a level of all sends; otherwise the line must name the person or hold
//     a keyword.
func (p Prefs) Wants(netID, window string, dm, mention bool, text string, now time.Time) bool {
	if p.DNDUntil > now.UnixMilli() {
		return false
	}
	lv := p.level(netID, window, dm)
	if lv == "none" {
		return false
	}
	if dm && !isOn(p.DMs) {
		return false
	}
	for _, q := range []*Quiet{p.Quiet, p.windowQuiet(netID, window)} {
		if p.quietAt(q, now) && !(dm && q.AllowDMs) {
			return false
		}
	}
	if lv == "all" {
		return true
	}
	if mention && (dm || isOn(p.Mentions)) {
		return true
	}
	return p.keywordHit(netID, window, text)
}

// Silenced is true when nothing from this window notifies the person: it is
// muted, or set to "nothing" for the window or its network.
func (p Prefs) Silenced(netID, window string) bool {
	return p.level(netID, window, !(window != "" && strings.ContainsRune("#&!+", rune(window[0])))) == "none"
}
