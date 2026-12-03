package bnc

import (
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"strings"
)

// fakeSASL makes the fake IRCd accept SASL with one account.
type fakeSASL struct {
	mechs string // value of the sasl= cap, e.g. "PLAIN,EXTERNAL,SCRAM-SHA-256"
	user  string
	pass  string
}

type saslSession struct {
	mech       string
	clientBare string
	serverFst  string
	nonce      string
	salted     []byte
	stage      int
}

func (fs *fakeSASL) fail(f *fakeIRCd, nick string) {
	f.Send(fmt.Sprintf(":irc.fake 904 %s :SASL authentication failed", nick))
}

func (fs *fakeSASL) ok(f *fakeIRCd, nick string) {
	f.Send(fmt.Sprintf(":irc.fake 900 %s %s!u@h %s :You are now logged in as %s", nick, nick, fs.user, fs.user))
	f.Send(fmt.Sprintf(":irc.fake 903 %s :SASL authentication successful", nick))
}

// step handles one AUTHENTICATE argument from the client.
func (fs *fakeSASL) step(f *fakeIRCd, s *saslSession, nick, arg string) {
	if arg == "*" {
		f.Send(fmt.Sprintf(":irc.fake 906 %s :SASL authentication aborted", nick))
		*s = saslSession{}
		return
	}
	if s.mech == "" {
		offered := false
		for _, m := range strings.Split(fs.mechs, ",") {
			if m == arg {
				offered = true
			}
		}
		if !offered {
			fs.fail(f, nick)
			return
		}
		s.mech = arg
		f.Send("AUTHENTICATE +")
		return
	}
	switch s.mech {
	case "PLAIN":
		raw, _ := base64.StdEncoding.DecodeString(arg)
		if string(raw) == "\x00"+fs.user+"\x00"+fs.pass {
			fs.ok(f, nick)
		} else {
			fs.fail(f, nick)
		}
	case "EXTERNAL":
		if arg == "+" {
			fs.ok(f, nick)
		} else {
			fs.fail(f, nick)
		}
	case "SCRAM-SHA-256":
		fs.scram(f, s, nick, arg)
	}
}

func (fs *fakeSASL) scram(f *fakeIRCd, s *saslSession, nick, arg string) {
	switch s.stage {
	case 0: // client-first
		raw, err := base64.StdEncoding.DecodeString(arg)
		if err != nil || !strings.HasPrefix(string(raw), "n,,") {
			fs.fail(f, nick)
			return
		}
		s.clientBare = strings.TrimPrefix(string(raw), "n,,")
		cnonce := parseSCRAMAttrs(s.clientBare)["r"]
		s.nonce = cnonce + "srvnonce123"
		salt := []byte("fake-salt-bytes")
		s.salted = pbkdf2SHA256([]byte(fs.pass), salt, 4096, sha256.Size)
		s.serverFst = fmt.Sprintf("r=%s,s=%s,i=4096", s.nonce, base64.StdEncoding.EncodeToString(salt))
		f.Send("AUTHENTICATE " + base64.StdEncoding.EncodeToString([]byte(s.serverFst)))
		s.stage = 1
	case 1: // client-final
		raw, err := base64.StdEncoding.DecodeString(arg)
		if err != nil {
			fs.fail(f, nick)
			return
		}
		msg := string(raw)
		attrs := parseSCRAMAttrs(msg)
		noProof := msg[:strings.LastIndex(msg, ",p=")]
		authMsg := s.clientBare + "," + s.serverFst + "," + noProof
		clientKey := hmacSHA256(s.salted, []byte("Client Key"))
		stored := sha256.Sum256(clientKey)
		sig := hmacSHA256(stored[:], []byte(authMsg))
		proof, _ := base64.StdEncoding.DecodeString(attrs["p"])
		if attrs["r"] != s.nonce || len(proof) != len(sig) {
			fs.fail(f, nick)
			return
		}
		rec := make([]byte, len(sig))
		for i := range rec {
			rec[i] = proof[i] ^ sig[i]
		}
		got := sha256.Sum256(rec)
		if got != stored {
			fs.fail(f, nick)
			return
		}
		serverSig := hmacSHA256(hmacSHA256(s.salted, []byte("Server Key")), []byte(authMsg))
		final := "v=" + base64.StdEncoding.EncodeToString(serverSig)
		f.Send("AUTHENTICATE " + base64.StdEncoding.EncodeToString([]byte(final)))
		s.stage = 2
	case 2: // client acknowledges the server signature
		if arg == "+" {
			fs.ok(f, nick)
		} else {
			fs.fail(f, nick)
		}
	}
}
