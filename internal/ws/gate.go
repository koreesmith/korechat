package ws

import (
	"context"
	"net/http"

	"github.com/koree/korechat/internal/auth"
)

type userKey struct{}

// Gate admits a websocket request only for someone who is signed in, whose
// session is still good (see auth.Sessions) and, when the request names a
// network, who owns that network. Network ids are made from the creation
// time, which is not a secret, so without the ownership check anyone signed in
// who learned or guessed another person's id could attach to their connection,
// read it and send as them.
//
// A network that is not theirs gets the same 404 as one that does not exist,
// so the answer does not reveal which ids are in use.
func Gate(secret string, sess auth.Sessions, owns func(userID, networkID string) bool, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		claims, status := auth.Verify(r, secret, sess)
		if status != 0 {
			http.Error(w, http.StatusText(status), status)
			return
		}
		if id := r.URL.Query().Get("network"); id != "" && !owns(claims.UserID, id) {
			http.Error(w, "network not found", http.StatusNotFound)
			return
		}
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), userKey{}, claims.UserID)))
	})
}
