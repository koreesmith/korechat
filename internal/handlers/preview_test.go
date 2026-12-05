package handlers

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"

	"github.com/koree/korechat/internal/preview"
)

// Whatever address is asked for, an internal one must never be fetched.
func TestPreviewEndpointsRefuseInternalAndNonWebLinks(t *testing.T) {
	hit := false
	inner := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { hit = true }))
	defer inner.Close()
	a := &API{preview: preview.NewFetcher()}
	for _, target := range []string{inner.URL, "http://169.254.169.254/latest/meta-data/", "file:///etc/passwd", "", "http://user:pw@example.org/"} {
		for name, h := range map[string]http.HandlerFunc{"preview": a.GetPreview, "image": a.GetPreviewImage} {
			rec := httptest.NewRecorder()
			h(rec, httptest.NewRequest("GET", "/x?url="+url.QueryEscape(target), nil))
			if rec.Code != http.StatusUnprocessableEntity {
				t.Errorf("%s %q: status %d, want 422", name, target, rec.Code)
			}
		}
	}
	if hit {
		t.Error("an internal server was contacted")
	}
}

func TestPreviewSlotsAreBounded(t *testing.T) {
	a := &API{preview: preview.NewFetcher()}
	for i := 0; i < cap(previewSlots); i++ {
		previewSlots <- struct{}{}
	}
	defer func() {
		for len(previewSlots) > 0 {
			<-previewSlots
		}
	}()
	rec := httptest.NewRecorder()
	a.GetPreview(rec, httptest.NewRequest("GET", "/x?url=https%3A%2F%2Fexample.org%2F", nil))
	if rec.Code != http.StatusTooManyRequests {
		t.Errorf("status %d, want 429 when every slot is taken", rec.Code)
	}
}
