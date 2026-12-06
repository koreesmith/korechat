package preview

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"strings"
	"testing"
	"time"
)

func TestAllowedRejectsInternalAddresses(t *testing.T) {
	no := []string{
		"127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254",
		"100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "::1", "fe80::1", "fc00::1", "fd12::1",
		"::ffff:127.0.0.1", "::ffff:10.0.0.1", "::", "64:ff9b::7f00:1", "2001:db8::1",
	}
	for _, s := range no {
		if Allowed(netip.MustParseAddr(s)) {
			t.Errorf("%s must be blocked", s)
		}
	}
	for _, s := range []string{"93.184.216.34", "8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"} {
		if !Allowed(netip.MustParseAddr(s)) {
			t.Errorf("%s should be allowed", s)
		}
	}
}

func TestParseURLOnlyWebLinks(t *testing.T) {
	for _, bad := range []string{"", "ftp://x.org/a", "file:///etc/passwd", "javascript:alert(1)", "http://", "//x.org", "http://user:pw@x.org/", "gopher://x.org"} {
		if _, err := ParseURL(bad); err == nil {
			t.Errorf("%q should be refused", bad)
		}
	}
	if _, err := ParseURL("https://example.org/a?b=c"); err != nil {
		t.Error(err)
	}
}

// The test server is on 127.0.0.1, so every request to it must be refused.
func TestFetcherRefusesLoopbackAndOddPorts(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Error("the server was contacted")
		w.Write([]byte("<title>hi</title>"))
	}))
	defer srv.Close()
	f := NewFetcher()
	for _, u := range []string{srv.URL, strings.Replace(srv.URL, "127.0.0.1", "localhost", 1), "http://127.0.0.1:80/", "http://[::1]/", "http://169.254.169.254/latest/meta-data/", "http://0.0.0.0:80/", "http://10.0.0.1/"} {
		if _, err := f.Get(context.Background(), u); err == nil {
			t.Errorf("%s was fetched", u)
		}
		if _, _, err := f.Image(context.Background(), u); err == nil {
			t.Errorf("%s was fetched as an image", u)
		}
	}
}

func TestRedirectToInternalAddressIsRefused(t *testing.T) {
	// A redirect target is dialled through the same checks, so a public page
	// cannot bounce the server to an internal one. Exercise the client's rule
	// directly because tests cannot reach a public host.
	c := newClient(time.Second)
	req, _ := http.NewRequest("GET", "ftp://x.org/", nil)
	if err := c.CheckRedirect(req, nil); err == nil {
		t.Error("a non-web redirect was followed")
	}
	req, _ = http.NewRequest("GET", "http://example.org/", nil)
	via := make([]*http.Request, 3)
	if err := c.CheckRedirect(req, via); err == nil {
		t.Error("a fourth redirect was followed")
	}
	if err := c.CheckRedirect(req, via[:1]); err != nil {
		t.Errorf("a normal redirect was refused: %v", err)
	}
}

func TestParsePrefersOpenGraphAndResolvesImages(t *testing.T) {
	page := `<html><head><title>Plain title</title>
	<meta name="description" content="plain desc">
	<meta property="og:title" content="  OG   Title ">
	<meta property="og:description" content="OG desc">
	<meta property="og:site_name" content="Example">
	<meta property="og:image" content="/img/a.png">
	</head><body><meta property="og:title" content="ignored"></body></html>`
	base, _ := url.Parse("https://www.example.org/post/1")
	p := Parse([]byte(page), base)
	if p.Title != "OG Title" || p.Description != "OG desc" || p.Site != "Example" {
		t.Errorf("got %+v", p)
	}
	if p.Image != "https://www.example.org/img/a.png" {
		t.Errorf("image = %q", p.Image)
	}
}

func TestParseFallsBackToPlainTags(t *testing.T) {
	base, _ := url.Parse("https://www.example.org/")
	p := Parse([]byte(`<head><title>Just a title</title><meta name="description" content="d"></head>`), base)
	if p.Title != "Just a title" || p.Description != "d" || p.Site != "example.org" || p.Image != "" {
		t.Errorf("got %+v", p)
	}
	// A picture on some other scheme is dropped.
	p = Parse([]byte(`<meta property="og:image" content="javascript:alert(1)"><title>t</title>`), base)
	if p.Image != "" {
		t.Errorf("unsafe image kept: %q", p.Image)
	}
	long := strings.Repeat("word ", 200)
	p = Parse([]byte(`<title>`+long+`</title>`), base)
	if len([]rune(p.Title)) > 160 {
		t.Errorf("title not clipped: %d", len([]rune(p.Title)))
	}
}
