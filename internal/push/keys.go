// Package push sends browser push notifications (Web Push) for mentions,
// direct messages and reminders that arrive while no KoreChat page is open.
package push

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"

	webpush "github.com/SherClockHolmes/webpush-go"
)

// Keys are the server's VAPID keys. They identify this server to the browsers'
// push services; a subscription is bound to the public key it was made with,
// so losing or changing them silently ends every subscription.
type Keys struct {
	Public  string `json:"public"`
	Private string `json:"private"`
}

// LoadOrCreateKeys reads the keys from dir/vapid.json, making them on first
// use. The file is readable by the server only.
func LoadOrCreateKeys(dir string) (*Keys, error) {
	path := filepath.Join(dir, "vapid.json")
	if b, err := os.ReadFile(path); err == nil {
		var k Keys
		if json.Unmarshal(b, &k) != nil || k.Public == "" || k.Private == "" {
			return nil, fmt.Errorf("push: %s is damaged; remove it to make new keys (every device then has to turn push on again)", path)
		}
		return &k, nil
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	priv, pub, err := webpush.GenerateVAPIDKeys()
	if err != nil {
		return nil, err
	}
	k := &Keys{Public: pub, Private: priv}
	b, _ := json.Marshal(k)
	tmp, err := os.CreateTemp(dir, ".vapid-*")
	if err != nil {
		return nil, err
	}
	defer os.Remove(tmp.Name())
	if err := tmp.Chmod(0o600); err != nil {
		tmp.Close()
		return nil, err
	}
	if _, err := tmp.Write(b); err != nil {
		tmp.Close()
		return nil, err
	}
	if err := tmp.Close(); err != nil {
		return nil, err
	}
	// Link rather than rename, so two servers starting together cannot
	// replace each other's keys: the first to link wins, the other reads it.
	if err := os.Link(tmp.Name(), path); err != nil {
		if errors.Is(err, os.ErrExist) {
			return LoadOrCreateKeys(dir)
		}
		return nil, err
	}
	return k, nil
}
