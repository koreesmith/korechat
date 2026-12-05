package bnc

import (
	"net/url"
	"strings"
)

// metadataCap is the IRCv3 user metadata capability. Servers that lack it
// are simply not asked, and their users fall back to generated avatars.
const metadataCap = "draft/metadata-2"

// parseAvatarMetadata reads a METADATA event or an RPL_KEYVALUE (761) reply
// for the avatar key. It returns the nick the value belongs to (lowercase)
// and the URL, which is empty when the key was cleared. ok is false for any
// other line.
//
//	:server METADATA alice avatar * :https://example.org/a/{size}.png
//	:server 761 me alice avatar * :https://example.org/a/{size}.png
func parseAvatarMetadata(line string) (nick, avatar string, ok bool) {
	if strings.HasPrefix(line, "@") {
		sp := strings.Index(line, " ")
		if sp < 0 {
			return "", "", false
		}
		line = strings.TrimLeft(line[sp+1:], " ")
	}
	if strings.HasPrefix(line, ":") {
		sp := strings.Index(line, " ")
		if sp < 0 {
			return "", "", false
		}
		line = strings.TrimLeft(line[sp+1:], " ")
	}
	head, trailing, hasTrail := strings.Cut(line, " :")
	f := strings.Fields(head)
	if len(f) == 0 {
		return "", "", false
	}
	switch strings.ToUpper(f[0]) {
	case "METADATA": // METADATA <target> <key> <visibility> [:value]
		f = f[1:]
	case "761": // 761 <me> <target> <key> <visibility> [:value]
		if len(f) < 3 {
			return "", "", false
		}
		f = f[2:]
	default:
		return "", "", false
	}
	if len(f) < 2 || !strings.EqualFold(f[1], "avatar") {
		return "", "", false
	}
	target := f[0]
	if target == "*" || strings.HasPrefix(target, "#") || strings.HasPrefix(target, "&") {
		return "", "", false // our own value, or a channel's
	}
	if !hasTrail {
		return strings.ToLower(target), "", true
	}
	return strings.ToLower(target), cleanAvatarURL(trailing), true
}

// cleanAvatarURL accepts only absolute https URLs, with the {size}
// placeholder filled in. Anything else is dropped so a hostile value can
// never reach the page as a script or local address.
func cleanAvatarURL(v string) string {
	v = strings.TrimSpace(strings.ReplaceAll(v, "{size}", "128"))
	u, err := url.Parse(v)
	if err != nil || u.Scheme != "https" || u.Host == "" || u.User != nil || len(v) > 2000 {
		return ""
	}
	return u.String()
}
