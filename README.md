# KoreChat

A self-hosted IRC bouncer (BNC) with a modern web frontend. Connect to any IRC network and access your conversations from any browser — persistent connections, message history, multi-user support, and a full admin panel included.

## Features

- **IRC Bouncer** — persistent upstream connections survive browser disconnects; replay history on reconnect
- **IRCv3**: full capability negotiation with 15+ IRCv3 caps supported; the bouncer requests server-time, echo-message, chathistory, batch, away-notify, extended-join, account-tag, chghost, setname and cap-notify from upstream servers
- **Network compatibility**: reads ISUPPORT (CHANTYPES, CASEMAPPING, MONITOR, CHATHISTORY), works with servers that have no CAP support, tolerates long lines and non-UTF-8 text, and backs off with jitter when a server refuses connections
- **Authentication**: SASL PLAIN, SCRAM-SHA-256 and EXTERNAL, TLS client certificates, an option to accept self-signed server certificates, and an option to require SASL
- **Scrollback**: bounded replay on reconnect from ring buffers and Postgres, per-conversation direct message history, and dedup by server msgid
- **Multi-user** — user accounts with roles (admin/user), registration flow, avatar uploads
- **Message logging** — per-network searchable logs with export
- **Web frontend** — React single-page app served via nginx, PWA-ready
- **Admin panel** — manage users, view connections, monitor networks
- **Docker Compose** — single command to get the full stack running

## Architecture

```
browser (frontend/src)
    └── REST API + WebSocket (/api/v1, /ws)
         └── cmd/server/main.go       — HTTP router, entrypoint
              ├── internal/auth/      — JWT middleware (httpOnly cookie)
              ├── internal/handlers/  — REST API (auth, users, networks, logs, admin)
              ├── internal/ws/        — WebSocket transport, session lifecycle
              ├── internal/hub/       — central IRC state: users, channels, routing
              ├── internal/irc/       — IRCv3 command dispatcher
              ├── internal/bnc/       — bouncer: persistent upstream IRC connections
              ├── internal/proxy/     — IRC proxy mode (pass-through)
              ├── internal/store/     — Postgres persistence
              ├── internal/logging/   — message log storage and search
              ├── internal/networks/  — IRC network model
              ├── internal/users/     — user model (bcrypt passwords)
              ├── internal/models/    — Channel, Member, History
              └── pkg/ircv3/          — IRCv3 parser, formatter, tag escaping
```

## Getting the Code

**Stable (v1.2.0)**
```bash
git clone --branch v1.2.0 https://github.com/koreesmith/korechat.git
```

**Latest development (main)**
```bash
git clone https://github.com/koreesmith/korechat.git
```

## Quick Start

```bash
# 1. Copy and configure environment
cp .env.example .env
#    Edit .env — at minimum set JWT_SECRET, POSTGRES_PASSWORD, and the
#    matching password in DATABASE_URL (all three must agree)

# 2. Start the stack
docker compose up -d --build

# 3. Open http://localhost and complete first-run setup
```

The setup wizard runs on first boot to create the admin account.

## Project Structure

```
korechat/
├── cmd/server/main.go              — entrypoint, HTTP router
├── internal/
│   ├── auth/auth.go                — JWT issue/validate/refresh
│   ├── bnc/                        — bouncer connection manager
│   ├── config/config.go            — env-based config
│   ├── handlers/api.go             — REST API handlers
│   ├── hub/hub.go                  — central IRC broker & state
│   ├── irc/handler.go              — IRC command handlers
│   ├── logging/logger.go           — message logging
│   ├── models/models.go            — core IRC data models
│   ├── networks/network.go         — IRC network type
│   ├── proxy/proxy.go              — IRC proxy mode
│   ├── store/store.go              — Postgres queries
│   ├── users/users.go              — user type, bcrypt helpers
│   └── ws/ws.go                    — WebSocket transport
├── pkg/ircv3/message.go            — IRCv3 parser/formatter
├── frontend/
│   ├── src/                        : React single-page app (Vite)
│   │   ├── App.jsx, main.jsx       : root component and mount
│   │   ├── KoreChat.jsx            : the chat screen: state and wiring
│   │   ├── ircHandler.js, sendHandler.js : incoming IRC lines, and typed commands and messages
│   │   ├── chatHistory.js, uploads.js    : history loading, photo and code uploads
│   │   ├── state.js                : reducer and message de-duplication
│   │   ├── api.js, ws.js, irc.js   : REST client, websocket client, IRC line parser
│   │   ├── theme.jsx, helpers.jsx  : themes, text rendering helpers
│   │   ├── components/             : modals, input bar, messages, sidebar parts
│   │   └── pages/                  : login, setup and admin screens
│   ├── index.html
│   ├── public/                     : service worker, manifest, icons
│   ├── scripts/smoke.mjs           : headless browser smoke test
│   ├── nginx.conf                  — frontend nginx config
│   ├── Dockerfile.frontend
│   └── package.json                : Vite, React, ESLint, Playwright
├── Dockerfile
├── docker-compose.yml
├── Makefile
└── .env.example
```

## Testing

```bash
make test
```

Runs the suite with `go test -race`; tests that need Postgres are skipped unless `TEST_DATABASE_URL` is set. `make test-db` runs everything, including migrations, logging, replay and the network store, against a throwaway Postgres in Docker. The bouncer tests drive the real connection code against an in-process fake IRC server (`internal/bnc/fakeircd_test.go`) with profiles modelled on Ergo, ircd-seven (Libera) and a bare RFC 1459 server. CI runs the same on pushes to `main` and version branches and on pull requests. 

### Frontend

The browser app is a Vite project in `frontend/`. Node 20 or newer is required.

```bash
make frontend-dev    # dev server on :5173, proxies /api and /ws to the Go server on :8080
make frontend-build  # production bundle in frontend/dist
make frontend-test   # lint, build, and load the bundle in headless Chromium with the API mocked
```

The smoke test checks that the login, setup and chat screens mount without runtime errors. It does not yet exercise IRC traffic. `docker compose build` builds the bundle inside the frontend image, so the host needs no Node.

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `HTTP_ADDR` | `:8080` | HTTP/WS listen address |
| `WS_PATH` | `/ws` | WebSocket endpoint path |
| `SERVER_NAME` | `korechat.net` | IRC server name in numerics |
| `SERVER_VERSION` | `KoreChat/1.0` | Version string in 002 numeric |
| `MOTD` | `Welcome…` | Message of the Day |
| `JWT_SECRET` | none | JWT signing secret. **Required**: the server refuses to start if it is empty, a `changeme` placeholder, or shorter than 32 characters (`openssl rand -hex 32`) |
| `COOKIE_SECURE` | `auto` | `auto` sets the cookie `Secure` flag when the request was https (direct or via `X-Forwarded-Proto`); `true` always, `false` never |
| `ALLOWED_ORIGINS` | none | Extra origins allowed to open a websocket, comma separated. The serving host is always allowed; other sites are refused |
| `POSTGRES_DB` | `korechat` | Database name (used by postgres container on first init only) |
| `POSTGRES_USER` | `korechat` | Database user (used by postgres container on first init only) |
| `POSTGRES_PASSWORD` | — | Database password (used by postgres container on first init only) |
| `DATABASE_URL` | — | Full Postgres connection string — **this is what the backend uses**; the password here must match `POSTGRES_PASSWORD` |
| `IRC_DEBUG` | `false` | Log raw IRC lines to stdout |
| `FRONTEND_PORT` | `80` | Host port for the nginx frontend |

## API Endpoints

| Method | Path | Description |
|---|---|---|
| `POST` | `/api/v1/setup` | First-run admin account creation |
| `POST` | `/api/v1/auth/login` | Login |
| `POST` | `/api/v1/auth/logout` | Logout |
| `GET` | `/api/v1/auth/me` | Current user info |
| `GET/PATCH` | `/api/v1/profile` | User profile & password change |
| `DELETE` | `/api/v1/profile` | Delete own account |
| `GET/POST` | `/api/v1/networks` | List / add IRC networks |
| `PATCH/DELETE` | `/api/v1/networks/:id` | Update / remove network |
| `POST` | `/api/v1/networks/:id/connect` | Connect bouncer to network |
| `GET` | `/api/v1/networks/:id/input-history?target=` | Lines you sent in one window, newest first |
| `POST` | `/api/v1/networks/:id/input-history` | Remember a sent line (`{target, text}`); credentials such as `/msg NickServ identify` are never stored |
| `POST` | `/api/v1/networks/:id/disconnect` | Disconnect bouncer from network |
| `GET` | `/api/v1/history` | One page of a conversation by keyset cursor (`before`, `after`, `around`, `around_msgid`), oldest first |
| `GET` | `/api/v1/networks/{id}/avatars` | Avatar URLs other users publish through IRCv3 metadata |
| `GET` | `/api/v1/unread` | Windows with unread lines, from synced read markers |
| `PUT` | `/api/v1/read-markers` | Mark a window read up to a time |
| `POST` | `/api/v1/read-markers/all` | Mark every window read |
| `GET` `POST` `DELETE` | `/api/v1/saved` | Saved messages and their reminders (`POST` saves or changes a reminder, `DELETE /saved/{id}` removes) |
| `GET` | `/api/v1/reactions?network_id=&target=` | Emoji reactions in one window, as `{msgid, nick, emoji}` |
| `GET` | `/api/v1/thread?network_id=&msgid=` | A message with every reply to it, oldest first |
| `GET` | `/api/v1/preview?url=` | Title, description and picture of a link, fetched by the server (public addresses only, ports 80 and 443) |
| `GET` | `/api/v1/preview/image?url=` | A picture from another site, served through the server (JPEG, PNG, GIF, WebP up to 8 MB) |
| `GET` | `/api/v1/logs` | Search message logs (`search`, `nick`, `channel`, `conversation`, dates, `chat_only`, `mentions`) |
| `DELETE` | `/api/v1/logs` | Clear logs |
| `GET` | `/api/v1/logs/export` | Export logs |
| `GET/PATCH` | `/api/v1/logs/settings` | Log settings |
| `GET` | `/api/v1/export/user-data` | Export all user data |
| `GET/POST/PATCH/DELETE` | `/api/v1/admin/users` | Admin user management |
| `GET` | `/health` | Health check |
| `WS` | `/ws` | IRC WebSocket connection |

## IRCv3 Capabilities

| Capability | Description |
|---|---|
| `multi-prefix` | All prefixes in NAMES (not just highest) |
| `away-notify` | AWAY broadcast to shared-channel members |
| `account-notify` | Account changes broadcast |
| `extended-join` | JOIN includes account + realname |
| `sasl` | SASL PLAIN authentication |
| `server-time` | `time=` tag on all outgoing messages |
| `message-tags` | Client-supplied `+tags` forwarded |
| `batch` | Batch support (NAMES, history) |
| `labeled-response` | Request/reply correlation via `label=` tag |
| `echo-message` | Sender receives their own PRIVMSG back |
| `invite-notify` | Ops notified of INVITE events |
| `cap-notify` | Runtime capability changes |
| `userhost-in-names` | NAMES includes user@host |
| `chghost` | Host changes broadcast as CHGHOST |
| `setname` | Realname changes via SETNAME |
| `draft/chathistory` | Per-channel history replay |

## IRC Commands

`CAP` `NICK` `USER` `PING` `PONG` `JOIN` `PART` `PRIVMSG` `NOTICE` `TOPIC` `NAMES` `LIST` `WHO` `WHOIS` `MODE` `AWAY` `QUIT` `KICK` `INVITE` `CHATHISTORY` `SETNAME` `OPER`
