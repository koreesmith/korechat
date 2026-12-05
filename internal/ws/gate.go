package ws

import (
	"net/http"

	"github.com/koree/korechat/internal/auth"
)

// Gate admits a websocket request only for someone who is signed in and, when
// the request names a network, who owns that network. Network ids are
// sequential, so without the ownership check any signed-in person could
// attach to someone else's connection, read it and send as them.
//
// A network that is not theirs gets the same 404 as one that does not exist,
// so the answer does not reveal which ids are in use.
func Gate(secret string, owns func(userID, networkID string) bool, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		claims, ok := auth.ClaimsFromRequest(r, secret)
		if !ok {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		if id := r.URL.Query().Get("network"); id != "" && !owns(claims.UserID, id) {
			http.Error(w, "network not found", http.StatusNotFound)
			return
		}
		next.ServeHTTP(w, r)
	})
}
