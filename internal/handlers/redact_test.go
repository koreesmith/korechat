package handlers

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/koree/korechat/internal/networks"
)

func TestRedactNetworkNeverExposesPrivateKey(t *testing.T) {
	n := &networks.Network{Name: "x", ClientCert: "CERT", ClientKey: "SECRET-KEY", HasClientCert: true}
	out, _ := json.Marshal(redactNetworks([]*networks.Network{n}))
	if strings.Contains(string(out), "SECRET-KEY") {
		t.Errorf("private key leaked: %s", out)
	}
	if !strings.Contains(string(out), `"has_client_cert":true`) {
		t.Errorf("has_client_cert missing: %s", out)
	}
	if n.ClientKey != "SECRET-KEY" {
		t.Error("redaction must not modify the stored network")
	}
}
