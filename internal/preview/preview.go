package preview

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"golang.org/x/net/html"
)

const (
	maxHTML    = 512 << 10
	MaxImage   = 8 << 20
	cacheTTL   = 30 * time.Minute
	cacheLimit = 500
	userAgent  = "Mozilla/5.0 (compatible; LinkPreview/1.0)"
)

// Preview is what the page shows under a link.
type Preview struct {
	URL         string `json:"url"`
	Title       string `json:"title,omitempty"`
	Description string `json:"description,omitempty"`
	Site        string `json:"site,omitempty"`
	Image       string `json:"image,omitempty"` // absolute URL, fetched through Image()
}

type entry struct {
	p   *Preview
	err error
	at  time.Time
}

// Fetcher fetches and remembers previews.
type Fetcher struct {
	client *http.Client
	mu     sync.Mutex
	cache  map[string]entry
}

func NewFetcher() *Fetcher {
	return &Fetcher{client: newClient(8 * time.Second), cache: map[string]entry{}}
}

// ParseURL accepts only http and https links with a host and no credentials.
func ParseURL(raw string) (*url.URL, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" || u.User != nil {
		return nil, errors.New("not a web link")
	}
	return u, nil
}

func (f *Fetcher) get(ctx context.Context, u *url.URL, accept string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", userAgent)
	req.Header.Set("Accept", accept)
	return f.client.Do(req)
}

// Get returns the preview for a link, from memory when it was fetched recently.
func (f *Fetcher) Get(ctx context.Context, raw string) (*Preview, error) {
	u, err := ParseURL(raw)
	if err != nil {
		return nil, err
	}
	key := u.String()
	f.mu.Lock()
	if e, ok := f.cache[key]; ok && time.Since(e.at) < cacheTTL {
		f.mu.Unlock()
		return e.p, e.err
	}
	f.mu.Unlock()

	p, err := f.fetch(ctx, u)
	f.mu.Lock()
	if len(f.cache) >= cacheLimit {
		for k, e := range f.cache { // drop the expired, or anything, to stay bounded
			if time.Since(e.at) >= cacheTTL || len(f.cache) >= cacheLimit {
				delete(f.cache, k)
			}
			if len(f.cache) < cacheLimit {
				break
			}
		}
	}
	f.cache[key] = entry{p: p, err: err, at: time.Now()}
	f.mu.Unlock()
	return p, err
}

func (f *Fetcher) fetch(ctx context.Context, u *url.URL) (*Preview, error) {
	resp, err := f.get(ctx, u, "text/html,application/xhtml+xml")
	if err != nil {
		return nil, errors.New("could not reach that link")
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("the site answered %d", resp.StatusCode)
	}
	ct := strings.ToLower(resp.Header.Get("Content-Type"))
	if !strings.Contains(ct, "text/html") && !strings.Contains(ct, "application/xhtml") {
		return nil, errors.New("not a web page")
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxHTML))
	if err != nil {
		return nil, errors.New("could not read that page")
	}
	p := Parse(body, resp.Request.URL)
	p.URL = u.String()
	if p.Title == "" && p.Description == "" && p.Image == "" {
		return nil, errors.New("nothing to preview")
	}
	return p, nil
}

func clip(s string, n int) string {
	s = strings.Join(strings.Fields(s), " ")
	r := []rune(s)
	if len(r) > n {
		return string(r[:n-1]) + "…"
	}
	return s
}

// Parse reads the title, description, site name and picture from a page. Open
// Graph tags win over Twitter cards, which win over plain tags.
func Parse(body []byte, base *url.URL) *Preview {
	meta := map[string]string{}
	var title string
	z := html.NewTokenizer(bytes.NewReader(body))
loop:
	for {
		switch z.Next() {
		case html.ErrorToken:
			break loop
		case html.StartTagToken, html.SelfClosingTagToken:
			t := z.Token()
			switch t.Data {
			case "meta":
				var key, val string
				for _, a := range t.Attr {
					switch a.Key {
					case "property", "name":
						if key == "" {
							key = strings.ToLower(a.Val)
						}
					case "content":
						val = a.Val
					}
				}
				if key != "" && val != "" {
					if _, seen := meta[key]; !seen {
						meta[key] = val
					}
				}
			case "title":
				if title == "" && z.Next() == html.TextToken {
					title = string(z.Text())
				}
			case "body":
				break loop // everything useful is in the head
			}
		}
	}
	first := func(keys ...string) string {
		for _, k := range keys {
			if v := strings.TrimSpace(meta[k]); v != "" {
				return v
			}
		}
		return ""
	}
	p := &Preview{
		Title:       clip(first("og:title", "twitter:title", ""), 160),
		Description: clip(first("og:description", "twitter:description", "description"), 300),
		Site:        clip(first("og:site_name"), 60),
	}
	if p.Title == "" {
		p.Title = clip(title, 160)
	}
	if img := first("og:image", "og:image:url", "twitter:image", "twitter:image:src"); img != "" {
		if ref, err := url.Parse(img); err == nil {
			abs := base.ResolveReference(ref)
			if abs.Scheme == "http" || abs.Scheme == "https" {
				p.Image = abs.String()
			}
		}
	}
	if p.Site == "" && base != nil {
		p.Site = strings.TrimPrefix(base.Hostname(), "www.")
	}
	return p
}

// Image fetches a picture so the browser never has to contact the site. It
// returns the bytes and a content type that is always an image type.
func (f *Fetcher) Image(ctx context.Context, raw string) ([]byte, string, error) {
	u, err := ParseURL(raw)
	if err != nil {
		return nil, "", err
	}
	resp, err := f.get(ctx, u, "image/*")
	if err != nil {
		return nil, "", errors.New("could not reach that image")
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, "", fmt.Errorf("the site answered %d", resp.StatusCode)
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, MaxImage+1))
	if err != nil {
		return nil, "", errors.New("could not read that image")
	}
	if len(data) > MaxImage {
		return nil, "", errors.New("image too large")
	}
	// Decide from the bytes, not from what the site claims. SVG is excluded
	// because it can carry script.
	ct := http.DetectContentType(data)
	switch ct {
	case "image/jpeg", "image/png", "image/gif", "image/webp":
		return data, ct, nil
	}
	return nil, "", errors.New("not a supported image")
}
