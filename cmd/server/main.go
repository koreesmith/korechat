package main

import (
	"context"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"

	"github.com/koree/korechat/internal/auth"
	"github.com/koree/korechat/internal/bnc"
	"github.com/koree/korechat/internal/config"
	"github.com/koree/korechat/internal/handlers"
	"github.com/koree/korechat/internal/hub"
	"github.com/koree/korechat/internal/logging"
	"github.com/koree/korechat/internal/networks"
	"github.com/koree/korechat/internal/passkey"
	"github.com/koree/korechat/internal/preview"
	"github.com/koree/korechat/internal/push"
	"github.com/koree/korechat/internal/scheduler"
	"github.com/koree/korechat/internal/reminders"
	"github.com/koree/korechat/internal/secrets"
	"github.com/koree/korechat/internal/store"
	"github.com/koree/korechat/internal/ws"
)

func main() {
	cfg := config.Load()
	if err := cfg.Validate(); err != nil {
		log.Fatalf("refusing to start: %v", err)
	}
	auth.SetCookieSecure(cfg.CookieSecure)
	log.Printf("KoreChat starting on %s (server: %s)", cfg.HTTPAddr, cfg.ServerName)

	// ── Postgres ──────────────────────────────────────────────────────────────
	db, err := store.Open(cfg.DatabaseURL)
	if err != nil {
		log.Fatalf("store: %v", err)
	}
	defer db.Close()

	// ── IRC hub (built-in server mode) ────────────────────────────────────────
	h := hub.New(hub.HubConfig{
		ServerName: cfg.ServerName,
		ServerVer:  cfg.ServerVer,
		MOTD:       cfg.MOTD,
	})

	// ── BNC manager ───────────────────────────────────────────────────────────
	// In-memory status store (network config lives in Postgres; only runtime
	// status — connecting/connected/error — lives in memory).
	ns := networks.NewStore()
	bm := bnc.NewManager(ns)
	bm.SetIRCDebug(cfg.IRCDebug)
	bm.SetPersistChannelsFn(func(networkID string, chans []string) {
		if err := db.SetJoinedChannels(networkID, chans); err != nil {
			log.Printf("bnc: persist joined channels for %s: %v", networkID, err)
		}
	})
	if cfg.IRCDebug {
		log.Println("IRC_DEBUG enabled — raw IRC lines will be logged")
	}

	// Load all networks from DB and start persistent connections
	allNets, err := db.ListAllNetworks()
	if err != nil {
		log.Fatalf("could not load networks: %v", err)
	}
	// People switched off (removed from the directory) keep their account and
	// history but do not stay connected to IRC.
	if states, err := db.UserStates(); err == nil {
		kept := allNets[:0]
		for _, n := range allNets {
			if states[n.UserID].DisabledAt == nil {
				kept = append(kept, n)
			}
		}
		allNets = kept
	}

	// ── Message logger ────────────────────────────────────────────────────────
	msgLogger := logging.New(db.RawDB())
	bm.SetLogFunc(msgLogger.Log)
	bm.SetReplayFunc(msgLogger.ReplayLines)

	bm.Start(allNets)

	// Make searching message text fast. On a large history this takes a while,
	// so it runs in the background; searches and logging carry on meanwhile.
	go func() {
		if err := db.EnsureSearchIndex(context.Background()); err != nil {
			log.Printf("%v", err)
		}
	}()

	// ── HTTP ──────────────────────────────────────────────────────────────────
	wsServer := ws.NewServer(h, bm, cfg.ServerName, cfg.AllowedOrigins)
	avatarDir  := "/data/avatars"
	uploadDir  := "/data/uploads"
	snippetDir := "/data/snippets"
	api := handlers.NewAPI(h, db, bm, msgLogger, cfg.JWTSecret, cfg.ServerName, avatarDir, uploadDir, snippetDir)

	// Sign in with a directory account. The settings come from the environment
	// and from what an administrator saved in the admin panel (the environment
	// wins). A saved lookup password is sealed with SETTINGS_KEY.
	box, err := secrets.New(cfg.SettingsKey)
	if err != nil {
		log.Fatalf("refusing to start: %v", err)
	}
	if err := api.SetLDAPSettings(cfg.LDAP, box); err != nil {
		// The environment alone was already checked above; this is a saved
		// setting that does not work. Start with directory sign-in off so an
		// administrator can still sign in and fix it.
		log.Printf("LDAP: the settings in force do not work, directory sign-in is OFF: %v", err)
	} else if cfg.LDAP.Enabled() || api.DirectoryEnabled() {
		log.Printf("LDAP sign-in enabled")
	}

	// Sessions are signed cookies; this is what lets a removal or a switch-off
	// end them. Answers are kept for a few seconds, and dropped at once when
	// this process changes someone.
	sessions := auth.NewSessionCache(db.SessionState, 10*time.Second)
	api.SetSessions(sessions)
	api.SetSessionHooks(handlers.SessionHooks{
		Revoke: func(userID string) {
			sessions.Forget(userID)
			wsServer.CloseUser(userID)
		},
		Suspend: func(userID string) {
			nets, _ := db.ListNetworks(userID)
			for _, n := range nets {
				bm.DisconnectNetwork(n.ID)
			}
		},
		Resume: func(userID string) {
			nets, _ := db.ListNetworks(userID)
			for _, listed := range nets {
				if n, err := db.GetNetwork(userID, listed.ID); err == nil {
					bm.ReconnectNetwork(n)
				}
			}
		},
	})
	go api.RunRecheck(context.Background())

	// Publishing our people's avatars to the IRC networks they use needs the
	// address the site is reached at.
	if strings.HasPrefix(cfg.PublicURL, "https://") {
		api.SetPublicURL(cfg.PublicURL)
	}
	api.SetAvatarRepublisher(bm.RepublishAvatar)
	if strings.HasPrefix(cfg.PublicURL, "https://") {
		bm.SetAvatarFn(api.PublishedAvatarURL)
		log.Printf("avatars: published to IRC networks that support it, as links under %s", cfg.PublicURL)
	} else {
		log.Printf("avatars: not published to IRC networks (needs PUBLIC_URL set to an https address)")
	}

	// Passkeys are tied to the site's host name, so they need PUBLIC_URL.
	if cfg.PublicURL != "" {
		if svc, err := passkey.New("KoreChat", cfg.PublicURL); err != nil {
			log.Printf("passkeys: OFF: %v", err)
		} else {
			api.SetPasskeys(svc)
			log.Printf("passkeys: sign-in with a passkey is on for %s", svc.RPID())
		}
	} else {
		log.Printf("passkeys: OFF (set PUBLIC_URL to turn this on)")
	}

	// Browser push: mentions, direct messages and reminders reach a person's
	// devices when no KoreChat page is open. A failure here only turns push off.
	var pushSvc *push.Service
	if cfg.PushEnabled {
		if keys, err := push.LoadOrCreateKeys(cfg.PushDir); err != nil {
			log.Printf("push: notifications are OFF: %v", err)
		} else {
			contact := cfg.PushContact
			if contact == "" {
				contact = "https://" + cfg.ServerName
			}
			pushSvc = push.New(db, keys, preview.SafeClient(15*time.Second), contact, func(userID string) bool {
				st, err := db.SessionState(userID)
				return err != nil || !st.Exists || st.Disabled
			})
			api.SetPush(pushSvc)
			bm.SetPushFn(pushSvc.Handle)
			log.Printf("push: notifications are on")
		}
	}

	// Reminders set on saved messages are delivered to open browser sessions.
	var remindPush reminders.Pusher
	if pushSvc != nil {
		remindPush = func(userID string, it *store.SavedItem) bool {
			return pushSvc.Reminder(userID, it.NetworkID, it.Target, it.Nick, it.Text)
		}
	}
	go reminders.Run(context.Background(), db, bm.Notify, remindPush, 20*time.Second)

	// Messages scheduled to go out later are sent from here, with no page open.
	// One that cannot be sent is reported to the person's devices when push is on.
	var schedNotify scheduler.Notify
	if pushSvc != nil {
		schedNotify = func(userID string, m *store.Scheduled, text string) {
			pushSvc.Notice(userID, m.NetworkID, m.Target, "A scheduled message was not sent", "To "+m.Target+". "+text)
		}
	}
	go scheduler.New(db, bm, schedNotify).Run(context.Background(), 10*time.Second)

	r := chi.NewRouter()
	r.Use(middleware.RequestID)
	r.Use(middleware.RealIP)
	r.Use(middleware.Logger)
	r.Use(middleware.Recoverer)
	r.Use(timeoutExcept(30*time.Second, "/api/v1/backup/", "/api/v1/admin/backup/"))
	r.Use(corsMiddleware)

	// ── Public routes (no auth required) ─────────────────────────────────────
	r.Get("/health", api.Health)
	r.Get("/api/v1/setup", api.SetupStatus)
	r.Post("/api/v1/setup", api.SetupCreate)
	r.Post("/api/v1/auth/login", api.Login)
	r.Get("/api/v1/auth/passkeys/config", api.PasskeyConfig)
	r.Post("/api/v1/auth/passkeys/login/begin", api.PasskeyLoginBegin)
	r.Post("/api/v1/auth/passkeys/login/finish", api.PasskeyLoginFinish)
	// Public avatar lookup — used by frontend to resolve nicks to avatars
	r.Get("/api/v1/users/avatar/{username}", api.GetAvatarByUsername)
	// Serve uploaded avatar files
	r.Handle("/avatars/*", http.StripPrefix("/avatars/", http.FileServer(http.Dir(avatarDir))))
	// Serve uploaded photo files
	r.Handle("/uploads/*", http.StripPrefix("/uploads/", http.FileServer(http.Dir(uploadDir))))
	// Serve code snippets (public — linked to from IRC messages)
	r.Handle("/snippets/*", http.StripPrefix("/snippets/", http.FileServer(http.Dir(snippetDir))))

	// ── Authenticated routes ──────────────────────────────────────────────────
	r.Group(func(r chi.Router) {
		r.Use(auth.Middleware(cfg.JWTSecret, sessions))

		r.Post("/api/v1/auth/logout", api.Logout)
		r.Get("/api/v1/auth/me", api.Me)

		// Self-service profile
		r.Patch("/api/v1/profile", api.UpdateProfile)
		r.Delete("/api/v1/profile", api.DeleteAccount)
		r.Post("/api/v1/profile/avatar", api.UploadAvatar)
		r.Get("/api/v1/profile/avatar-sharing", api.GetAvatarSharing)
		r.Put("/api/v1/profile/avatar-sharing", api.PutAvatarSharing)
		r.Get("/api/v1/profile/passkeys", api.ListPasskeys)
		r.Get("/api/v1/profile/directory-move", api.MoveOffer)
		r.Post("/api/v1/profile/directory-move", api.MoveMine)
		r.Post("/api/v1/profile/passkeys/begin", api.PasskeyRegisterBegin)
		r.Post("/api/v1/profile/passkeys/finish", api.PasskeyRegisterFinish)
		r.Patch("/api/v1/profile/passkeys/{id}", api.RenamePasskey)
		r.Delete("/api/v1/profile/passkeys/{id}", api.DeletePasskey)

		// Photo and snippet uploads for channel messages
		r.Post("/api/v1/upload/photo", api.UploadPhoto)
		r.Post("/api/v1/upload/snippet", api.UploadSnippet)

		r.Route("/api/v1/networks", func(r chi.Router) {
			r.Get("/", api.ListNetworks)
			r.Post("/", api.CreateNetwork)
			r.Get("/{id}", api.GetNetwork)
			r.Patch("/{id}", api.UpdateNetwork)
			r.Delete("/{id}", api.DeleteNetwork)
			r.Post("/{id}/disconnect", api.DisconnectNetwork)
			r.Post("/{id}/connect", api.ReconnectNetwork)
			r.Get("/{id}/avatars", api.GetNetworkAvatars)
			r.Get("/{id}/input-history", api.GetInputHistory)
			r.Post("/{id}/input-history", api.AddInputHistory)
		})

		// ── Conversation history (keyset pagination) ──────────────────────────
		r.Get("/api/v1/history", api.GetHistory)

		// ── Read markers and unread counts ────────────────────────────────────
		r.Get("/api/v1/saved", api.GetSaved)
		r.Post("/api/v1/saved", api.SaveItem)
		r.Delete("/api/v1/saved/{id}", api.DeleteSaved)
		r.Get("/api/v1/reactions", api.GetReactions)
		r.Get("/api/v1/thread", api.GetThread)
		r.Get("/api/v1/preview", api.GetPreview)
		r.Get("/api/v1/preview/image", api.GetPreviewImage)
		r.Get("/api/v1/unread", api.GetUnread)
		r.Get("/api/v1/digest", api.GetDigest)
		r.Put("/api/v1/read-markers", api.SetReadMarker)
		r.Post("/api/v1/read-markers/all", api.MarkAllRead)

		// ── Logging routes ────────────────────────────────────────────────────
		r.Route("/api/v1/logs", func(r chi.Router) {
			r.Get("/", api.QueryLogs)
			r.Delete("/", api.DeleteLogs)
			r.Get("/settings", api.GetLogSettings)
			r.Patch("/settings", api.UpdateLogSettings)
			r.Get("/export", api.ExportLogs)
			r.Get("/networks", api.GetLogNetworks)
			r.Get("/channels", api.GetLogChannels)
		})

		// ── Backup and restore of a person's own data ────────────────────────
		r.Post("/api/v1/backup/export", api.ExportMyBackup)
		r.Post("/api/v1/backup/restore", api.RestoreMyBackup)

		// ── Browser push notifications ────────────────────────────────────────
		r.Get("/api/v1/push/config", api.PushConfig)
		r.Put("/api/v1/push/subscription", api.PushSubscribe)
		r.Delete("/api/v1/push/subscription", api.PushUnsubscribe)
		r.Post("/api/v1/push/test", api.PushTest)
		r.Get("/api/v1/scheduled", api.ScheduledList)
		r.Post("/api/v1/scheduled", api.ScheduledCreate)
		r.Put("/api/v1/scheduled/settings", api.SchedulePolicyPut)
		r.Put("/api/v1/scheduled/{id}", api.ScheduledUpdate)
		r.Post("/api/v1/scheduled/{id}/send", api.ScheduledSendNow)
		r.Delete("/api/v1/scheduled/{id}", api.ScheduledDelete)
		r.Get("/api/v1/notify-prefs", api.NotifyPrefsGet)
		r.Put("/api/v1/notify-prefs", api.NotifyPrefsPut)

		// ── User data export ──────────────────────────────────────────────────
		r.Get("/api/v1/export/user-data", api.ExportUserData)

		// ── Admin-only routes ─────────────────────────────────────────────────
		r.Group(func(r chi.Router) {
			r.Use(auth.RequireAdmin)
			r.Get("/api/v1/admin/users", api.AdminListUsers)
			r.Post("/api/v1/admin/users", api.AdminCreateUser)
			r.Patch("/api/v1/admin/users/{id}", api.AdminUpdateUser)
			r.Delete("/api/v1/admin/users/{id}", api.AdminDeleteUser)
			r.Post("/api/v1/admin/backup/export", api.AdminExportBackup)
			r.Post("/api/v1/admin/backup/restore", api.AdminRestoreBackup)
			r.Get("/api/v1/admin/ldap", api.AdminLDAPStatus)
			r.Post("/api/v1/admin/ldap/test", api.AdminLDAPTest)
			r.Post("/api/v1/admin/ldap/recheck", api.AdminLDAPRecheck)
			r.Get("/api/v1/admin/ldap/move", api.AdminMovePreview)
			r.Post("/api/v1/admin/ldap/move", api.AdminMove)
			r.Get("/api/v1/admin/ldap/settings", api.AdminLDAPSettings)
			r.Put("/api/v1/admin/ldap/settings", api.AdminLDAPSave)
			r.Delete("/api/v1/admin/ldap/settings", api.AdminLDAPReset)
			r.Post("/api/v1/admin/ldap/settings/test", api.AdminLDAPTestSettings)
			r.Post("/api/v1/admin/ldap/settings/browse", api.AdminLDAPBrowse)
		})
	})

	// ── WebSocket (auth read from cookie before upgrade) ─────────────────────
	// The gate also checks that a network named in the request is the
	// caller's own; ids are sequential so they cannot be treated as secret.
	r.Get(cfg.WSPath, ws.Gate(cfg.JWTSecret, sessions, func(userID, networkID string) bool {
		_, err := db.GetNetwork(userID, networkID)
		return err == nil
	}, wsServer).ServeHTTP)

	log.Printf("Listening on %s", cfg.HTTPAddr)
	if err := http.ListenAndServe(cfg.HTTPAddr, r); err != nil {
		log.Fatalf("server error: %v", err)
	}
}

// timeoutExcept is the usual request timeout, except for paths that move whole
// backups, which run as long as the data takes.
func timeoutExcept(d time.Duration, prefixes ...string) func(http.Handler) http.Handler {
	with := middleware.Timeout(d)
	return func(next http.Handler) http.Handler {
		limited := with(next)
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			for _, p := range prefixes {
				if strings.HasPrefix(r.URL.Path, p) {
					next.ServeHTTP(w, r)
					return
				}
			}
			limited.ServeHTTP(w, r)
		})
	}
}

func corsMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", r.Header.Get("Origin"))
		w.Header().Set("Access-Control-Allow-Credentials", "true")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}
