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

## Upgrading

Back up first, then rehearse the upgrade on a copy of your data before touching the live server:

```
scripts/rehearse-upgrade.sh korechat.dump
```

It loads your `pg_dump` into a throwaway Postgres, upgrades it with the current code and reports row counts before and after. The full checklist, including what to check by hand and how to roll back, is in [docs/release-checklist.md](docs/release-checklist.md).

## Phones and installing

KoreChat works as an installed app on phones and tablets (a "progressive web app").

- **Install.** Settings, Notifications, "Install as an app" shows an Install button when the browser offers one. On iPhone and iPad use Share, then Add to Home Screen. Browsers only offer installing over https (or `localhost`).
- **Opens quickly.** The service worker keeps the app's files (they have a hash in their name, so a kept file never goes stale). The page itself is fetched from the network first, so a new version shows on the next open; if the network is slow (over 2.5 seconds) or gone, the copy from your last visit opens instead. Messages, the API, the websocket, avatars and uploads are never kept: what you read always comes from the server. Offline you get the app, not your history.
- **Layout.** The sidebar is a drawer (menu button, or swipe right from the left part of the screen; swipe left to close). The message box stays above the on-screen keyboard, and the app keeps clear of notches and the home bar. Nothing scrolls sideways; long links wrap.
- **Fingers.** Buttons in the header, message box, drawer and message actions are at least 40 pixels. Tap a message to show its actions (react, reply, save, remind, edit, delete); tap elsewhere to put them away. Taps on links, pictures and buttons inside a message do what they say instead.
- The swipe leaves the very edge of the screen alone, since phones use it for "back".
- Do not unregister the service worker: browsers drop the push subscription with it.

## Scheduled messages

Write a message now and have it go out later. The bouncer stays connected, so it is sent with no browser open, and it survives a restart. Use the clock next to the emoji and image buttons above the message box: pick "In 1 hour", "This evening", "Tomorrow, 9:00 AM" or "Monday, 9:00 AM", or choose a date and time. Times are in your own time zone, including across daylight saving changes (a time that does not exist, such as 2:30 when the clocks jump forward, is moved on by the jump; a time that happens twice is the first one). Works for channels and direct messages on any network you have. A badge on the clock counts the messages waiting.

- **Waiting messages.** Open the list from the clock menu. Each message can be edited, sent now, or cancelled. A message that has gone out stays in the list for a day, then disappears; it appears in the timeline and history like any other when it is sent.
- **What can wait.** A plain message, or `/me`. Other commands (`/join`, `/nick` and so on) run when you press Send and cannot be scheduled; the clock says so. A message that really starts with a slash can be scheduled by typing two (`//shrug` is sent as `/shrug`). One line at a time, up to 400 bytes.
- **Held until someone is back.** For a direct message you can hold it until the other person is online, with a latest time after which it is either sent anyway or dropped, as you choose. The bouncer checks every 30 seconds with `ISON`, and also learns from `MONITOR` notices when your page already uses them. Nothing is sent before the time you chose.
- **If the server was not running at the due time.** You choose, in the waiting list: keep it there and let you decide (the default; it shows as missed and can be sent, changed or cancelled), or send it late. A message that is only a moment past due when the sender wakes up is not counted as missed.
- **If the network is down at the due time.** It is tried about once a minute for 15 minutes, then marked "not sent" in the list with a reason (and, if push is on, you get a notification). It stays in the list to send again or cancel.
- **Limits.** 50 waiting messages per person, up to 90 days ahead.
- **Backup.** Waiting messages are part of a backup and come back as waiting. One whose time passed while it was a file is handled as missed during downtime, as above, so restoring never sends a pile of old messages at once.
- **Privacy.** You see and change only your own. A scheduled message is stored as the line that will be sent, so it is readable by anyone with access to the database, like your message history.

## Away summary

After a quiet stretch KoreChat shows what you missed, so catching up does not mean opening every channel. It appears as a card at the top of the sidebar, or as a sheet over the bottom of the screen on a phone, when you open KoreChat on a device that was last open at least a chosen time ago (Settings, Notifications, "Summary after you were away": never, 1, 3 (default), 8 or 24 hours), and after you clear `/away` having been away for at least five minutes.

- **What it lists.** Mentions and replies to you first (grouped by channel, with who wrote and a short excerpt, and including threads where someone answered something you wrote), then direct messages, then the busiest channels with their counts and newest line. Each place has Open (it opens at the first unread message) and a check mark to mark it read. Dismiss closes it without marking anything; Mark all read does both. It shows ten places, with "Show all" for the rest.
- **One source of truth.** The counts come from the same read markers as the unread numbers in the sidebar, so what another device has already read is not listed. Muted channels, and windows set to "Nothing" in the notification settings, are left out unless a line in them mentions you. Excerpts are limited to three lines per place, so a very busy channel does not slow it down. It needs message logging, as unread counts do.
- **Away on this device.** "Away" is measured per device: the time since this browser was last open. A summary is not shown on a device you have never used before.

## Push notifications

Mentions, direct messages and reminders can reach a device when KoreChat is closed, through the browser's own push service (Web Push). Turn it on per device in Settings, Notifications, "Push notifications on this device", and use "Send a test" to check it.

- **Needs https.** Browsers only allow push on secure pages (or `localhost`). Over plain http the section explains that and offers nothing. On iPhone and iPad it also needs KoreChat added to the Home Screen first.
- **Only when no page is open.** A push is sent only if none of your browser tabs is connected to that network; with a tab open, that tab notifies you as before, so you are not told twice. A tab that is open but in the background still gets the push.
- **Your settings apply.** Your notification settings are kept on the server with your account, so they are the same on every device, and they are checked for every push. Quiet hours use the time zone of the device. Until you save settings for the first time, each device's own copy is used, as before.
- **What decides.** For each message, in this order: a pause stops everything; then the setting for that window (muted in the sidebar means nothing; otherwise the channel's own choice, then its network's choice, then the default: every message for direct messages, mentions for channels); "Nothing" stops everything; then quiet hours (everywhere, or for that channel) stop everything except direct messages if you allowed those; then "Everything" sends, and otherwise the line has to name you or hold one of your keywords. Keywords are whole words, any case, global ones from Settings plus extra ones for one channel. Right-click a channel, person or network and choose Notifications to set them; the screen says in plain words what the result is right now. The page and the server use the same rules, checked against the same cases.
- **Busy channels.** A window set to "Everything" pushes every line while no page is open, but never more than one push per device and window every 10 seconds (see Safety).
- **Short by default.** A push says who wrote and where ("bob mentioned you" in the title of the channel), never the message, unless you tick "Show the message text in the notification" for that device. The payload is encrypted for the device; the browser's push service cannot read it.
- **Keys.** The server makes its VAPID keys on first start and keeps them in `PUSH_KEY_DIR` (`./data/keys` in docker compose, mounted as `/data/keys`). Keep that folder: if it is lost, every device has to turn push on again. `PUSH_CONTACT` is the contact (`mailto:` or `https://`) sent to the push services; it defaults to `https://SERVER_NAME`. `PUSH_ENABLED=false` turns the feature off.
- **Devices.** Each browser is one device (up to 10 per person, the oldest is dropped beyond that). A device is removed when you turn it off, sign out, delete the account, or the browser's push service says it is gone; one that keeps failing is dropped after 10 failures in a row. Signing in on a browser that another person used takes that browser over.
- **Safety.** The server contacts the address the browser gave it, so it only talks to public https addresses (never loopback, private or link-local ones) and never follows redirects. At most one push per device and window every 10 seconds.
- Clicking a notification opens the window it was about.

## Commands from UnrealIRCd modules

- `/clones <min-sessions|nick> [server]` lists users sharing an address: with a number, those with at least that many sessions; with a nick, that person's clones; optionally on another server. `/clones` on its own makes the module show its built-in help. Needs the `third/clones` module, and the server may limit it to operators.
- `/plainusers` lists users who are not connected over TLS. Needs the `third/plainusers` module; the server limits it to operators.

KoreChat checks the arguments to `/clones`, sends the command, switches to the network's status window, and shows the replies there. On UnrealIRCd the module answers with one notice per clone in the form `IP (nick!user@host)` followed by a count such as `3 clones found`. If the server does not have a module, its own "unknown command" reply is shown. `/help clones` and `/help plainusers` give the short form.

### Other commands the server provides

A `/command` that KoreChat does not know is sent to the server as typed (in capitals, with its arguments), and the status window shows the server's answer, including its own "Unknown command" reply (which now names the command). This is how commands added by server modules or services work without KoreChat knowing about them, for example `/speedtest` or `/rehash`.

- Text that only looks like a command, such as a path (`/usr/bin/ls`), is sent as an ordinary message.
- Something that cannot be a command (`/jion#chan`) is refused as unknown, never posted to the channel.
- `/quit`, `/pass`, `/user`, `/cap`, `/authenticate`, `/ping`, `/pong`, `/webirc` and `/proxy` are managed by KoreChat and are not sent this way. `/die` and `/restart` are refused too. If you really mean one of them, use `/raw`, which sends exactly what you type.
- A command with a line break or control character, or longer than 400 characters, is refused.
- With `IRC_DEBUG=true` the raw send log hides anything that could be a password: `PASS`, `AUTHENTICATE`, `OPER`, services shortcuts such as `/ns identify ...`, and private messages to services.

## Passkeys

People can sign in with a passkey (a fingerprint, face, PIN or a security key) instead of typing a password. The password keeps working.

- **Turn it on:** set `PUBLIC_URL` in `.env` (for example `https://chat.example.org`). Passkeys are tied to that host name, so people have to open KoreChat at that exact address, and changing the address makes existing passkeys stop working. Without `PUBLIC_URL` passkeys are off and nothing is shown. For trying it on your own machine `http://localhost:8080` also works; browsers allow passkeys on localhost.
- **Add one:** Settings, Profile, Password, Passkeys, "Add a passkey". You confirm with your current password and then with your device. You can name, rename and remove passkeys there (up to 20 each).
- **Sign in:** on the sign-in page choose "Sign in with a passkey". You are not asked for a username, the device offers the passkeys it has for this site.
- **Device checks:** the device must verify you (PIN, fingerprint or face); a passkey that only proves the device is present is refused. If a passkey's counter goes backwards (a sign that it was copied) that sign-in is refused and logged, and the person can still use their password.
- **Directory accounts too:** a person who signs in through the directory (LDAP) can add and use passkeys. Adding one is confirmed with the directory password (the directory checks it). Every passkey sign-in asks the directory, without a password, whether the person is still listed and still passes the allow filter; if not, or if the directory cannot be reached, the sign-in is refused and the password route is the same as before. A passkey sign-in also keeps the role in step with the admin filter and switches back on an account that was switched off because the person had left, if the directory lists them again, exactly as a password sign-in does. With directory sign-in switched off, their passkeys do not work. A switched-off local account cannot sign in with a passkey.
- **Backups:** passkeys are not part of backups. After restoring onto a new server, people sign in with their password and add their passkeys again. A restore onto the same server leaves existing passkeys alone.
- **What is stored:** only the public half of each key, with its name, when it was made and last used. The private key never leaves the person's device.
- **Limits:** starting a sign-in is limited to 30 a minute per address, and failed sign-ins to 10 per five minutes, as with passwords. Behind a proxy that hides the address, that limit is shared by everyone.

Test it end to end (real server, real browser with a virtual authenticator, a throwaway database that is dropped afterwards):

```bash
TEST_DATABASE_URL='postgres://korechat:test@127.0.0.1:54329/postgres?sslmode=disable' scripts/e2e-passkeys.sh
```

## Backup and restore

Two kinds of backup can be made from the web interface, each a single compressed file.

- **My data and settings** (Settings, Profile, Data): your networks, theme and sidebar settings, saved messages, typing history, reactions, read positions, and optionally your message history. Anyone can make and restore their own, and a restore can only ever go into the account that uploads it.
- **The whole server** (Admin panel, Backup and restore, administrators only): every account with its networks and data, and the directory sign-in settings.

Things to know:

- **Passwords.** A passphrase locks the secrets in a file (account password hashes, network and SASL passwords, client certificate keys, the directory lookup password). Without one, a personal backup leaves them out and you re-enter them after restoring. A server backup always needs one. The passphrase cannot be recovered. Use at least 10 characters.
- **Restoring adds, it never deletes.** Networks are matched by name and address, so restoring twice does not duplicate anything. Messages already in the history are skipped. Accounts that already exist are left alone unless you choose to add the file's data to them.
- **Preview first.** Every restore shows exactly what it would add before anything changes, and a file that is damaged, from a newer version, or for the wrong purpose is refused without changing anything. A restore is one transaction: it all happens or none of it does.
- **Settings are only replaced when you tick the box.** Restored networks connect at once, as if you had just added them (except for accounts that are switched off).
- **The directory lookup password** is re-sealed with this server's `SETTINGS_KEY` when restored. Without a key on the new server it is not restored and the preview says so. `SETTINGS_KEY` itself is never in a backup.
- **Size.** A backup of 200,000 messages is about 2 MB and takes seconds; restoring runs at roughly 6,000 messages a second (a million-message history takes a few minutes). One backup or restore runs at a time per server.
- **Not included:** uploaded photos, avatar images and code snippets (they live in the data folder; copy it with your usual file backup), session state, and anything outside the database.

This does not replace a database backup (`pg_dump`, see Upgrading). Take both before an upgrade.

## Search speed

Searching message text uses a trigram index (`pg_trgm`) so it does not read every message you have ever logged. The server builds it in the background the first time it starts after an upgrade: it starts at once, and logging and searching keep working while the index is built (it is created with `CREATE INDEX CONCURRENTLY`). Rough numbers from a test database of 3 million messages: the index took about 100 seconds to build, takes about 300 MB per 1.5 GB of messages, and cut a search for an uncommon word from about 3 seconds to under 0.1 second. Results are the same with or without it.

- Words of one or two letters cannot use it and are as slow as before.
- A very common word still has to count its matches, so it is faster but not instant.
- The database user needs permission to create the `pg_trgm` extension (the default Postgres image allows it). If it cannot, the server logs a line starting with `search index:` and searching works as it did before.
- If the build is interrupted (restart, crash), the next start removes the unfinished index and builds it again.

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
| `LDAP_URL` | none | Turns on directory sign-in: `ldaps://host:636` or `ldap://host:389`. See [Sign in with LDAP](#sign-in-with-ldap) for this and the `LDAP_*` settings below |
| `LDAP_USER_BASE` | none | Where people are searched for, for example `ou=people,dc=example,dc=org`. Required with `LDAP_URL` |
| `LDAP_USER_FILTER` | `(uid={username})` | Search filter; `{username}` is replaced by the escaped name typed at sign-in |
| `LDAP_USERNAME_ATTR` | `uid` | The entry attribute that becomes the KoreChat username |
| `LDAP_DISPLAY_NAME_ATTR` | `cn` | The entry attribute that becomes the display name |
| `LDAP_BIND_DN`, `LDAP_BIND_PASSWORD` | none | Account used to search. Leave empty to search anonymously |
| `LDAP_ALLOW_FILTER` | none | Only people matching this may sign in (`{username}` and `{dn}` are available) |
| `LDAP_ADMIN_FILTER` | none | People matching this are admins (`{username}` and `{dn}` are available) |
| `LDAP_GROUP_BASE` | `LDAP_USER_BASE` | Where `LDAP_ALLOW_FILTER` and `LDAP_ADMIN_FILTER` search |
| `LDAP_STARTTLS` | `true` | Upgrade an `ldap://` connection to TLS before any password is sent |
| `LDAP_CA_FILE` | none | PEM file with an extra certificate authority to trust for the directory |
| `SETTINGS_KEY` | none | 32 random bytes (`openssl rand -hex 32`) that seal the directory lookup password when it is saved from the admin panel. Without it everything else can still be saved there, but not the password. Keep it out of backups of the database |
| `LDAP_RECHECK_INTERVAL` | `1h` | How often people who sign in with the directory are confirmed again (`30m`, `2h`; `0` turns it off). See [Sign in with LDAP](#sign-in-with-ldap) |
| `LDAP_ALLOW_PLAINTEXT` | `false` | Allow `ldap://` with no TLS at all. For testing on a trusted network only |

## Sign in with LDAP

People can sign in with their directory account. Local accounts keep working beside it.

You can set this up two ways, and mix them:

- **In the admin panel.** Admin panel, Directory sign-in, "Set up directory sign-in" (or "Edit settings"). "Test these settings" tries what is typed (and can look up a person) without saving; "Save" applies it at once, no restart. To save the lookup password here, set `SETTINGS_KEY` first; it is stored sealed (AES-256-GCM) and is never shown or returned again. Leave the password blank to keep the saved one.
- **In `.env`** (below). Anything set in the environment wins: that field shows as "set by the environment" and cannot be changed in the panel, so a setting you fixed in the deployment cannot be overridden from a browser. "Remove saved settings" forgets what was saved in the panel and goes back to the environment.

Plain `ldap://` with no TLS (`LDAP_ALLOW_PLAINTEXT`) and a certificate file on the server (`LDAP_CA_FILE`) can only be set in the environment. Settings that cannot work (for example plain `ldap://` with no TLS, or a filter without `{username}`) are refused with a message, both on Save and at start. Changes are logged by name (never values or passwords) with who made them.

**The directory's certificate.** KoreChat always checks it, and there is no way to switch that off, because every sign-in sends a password over this connection.

- **A certificate from a public authority (Let's Encrypt, for example) needs nothing.** Use `ldaps://your.host:636` and it works.
- **Pick instead of typing.** In the settings form, fill in the server, where people are found and the lookup account, then press "Choose from the directory". The directory is read (nothing is saved) and the search filter, username field, display name field, "Who may sign in" and "Who is an admin" become lists: the fields a person's entry carries, and the groups found (with how many members each has). Picking a group makes the filter for you; it matches groups that list members by full name (`member`, `uniqueMember`) or by short name (`memberUid`). A filter you wrote by hand is kept and shown as "A filter I write myself" with its text, never rewritten. Settings the server's environment fixes stay locked. If a directory has more than 200 groups only the first are listed; write a filter by hand for the rest.
- **A private authority, or a self-signed certificate:** in the admin panel, Directory sign-in, paste the certificate into "Directory's certificate" (the authority's certificate, or the directory's own if it signs itself). "Test these settings" uses it before you save. No file to copy and no change to `docker-compose.yml`. Only a certificate (`-----BEGIN CERTIFICATE-----`) is accepted; a private key is refused and never stored or shown back. It is trusted in addition to the public authorities.
- **`LDAP_CA_FILE`** still works for the same purpose (the file must be visible inside the container). If you use both, both are trusted.
- **The certificate must list the host as a subjectAltName**, and the name in `LDAP_URL` must be one of them. A certificate that only has the host in the old Common Name field is refused by every modern client; "Test these settings" says so in plain words, and also for a wrong name, an expired certificate and an unknown authority.

**Moving a local account to the directory.** A name that is already a local account is never taken over by a directory sign-in. Instead the account can be *moved*: it keeps its id, networks, history and settings, loses its KoreChat password, keeps its passkeys, ends every session, and signs in with the directory password from then on.

- **A person moves their own account.** After signing in with a local account that the directory also knows, a bar offers "Move it" (and "Not now", remembered on that browser). The same card is always in Settings, Profile, Password. It needs **both** passwords, the KoreChat one and the directory one, because the same name in the directory is not proof of being the same person. It shows what changes first (passkeys removed, a new role if the directory manages roles) and warns if this is the last local administrator.
- **An administrator moves people.** Admin panel, Directory sign-in, "Move local accounts to the directory…". It lists every local account with what the directory says (in the directory, not in it, not allowed in, could not be checked), ticks the ones that can move, and asks you to confirm that accounts with the same name are the same people (KoreChat matches by username only). Each account is looked up again just before it moves. Your own account is left for you to move yourself, and the last local administrator is never moved, so someone can always sign in when the directory is down.
- **Protected:** a move that would leave no administrator at all is refused, and moving is one step in the database, so an account is never half moved.
- **Not undoable from the screen.** The directory account is the only way in afterwards.

To set up with `.env`, set at least `LDAP_URL` and `LDAP_USER_BASE` and restart.

```
LDAP_URL=ldaps://ldap.example.org:636
LDAP_BIND_DN=cn=reader,dc=example,dc=org
LDAP_BIND_PASSWORD=...
LDAP_USER_BASE=ou=people,dc=example,dc=org
LDAP_USER_FILTER=(uid={username})
# Optional: who may sign in, and who is an admin
LDAP_GROUP_BASE=ou=groups,dc=example,dc=org
LDAP_ALLOW_FILTER=(&(cn=chat-users)(member={dn}))
LDAP_ADMIN_FILTER=(&(cn=chat-admins)(member={dn}))
```

How it behaves:

- **One form.** The sign-in page is unchanged. A name that belongs to a local account is checked locally and never sent to the directory, so local admins can still sign in when the directory is down. Any other name is looked up in the directory.
- **First sign-in creates the account.** It has no stored password and is marked "directory" in the admin list. The username comes from `LDAP_USERNAME_ATTR` and must be letters, digits and `. _ @ -`.
- **Local names are protected.** If a directory entry would give a name that is already a local account, the sign-in is refused. A directory person can never become a local account.
- **Passwords stay in the directory.** KoreChat cannot change or reset them, and confirming "delete my account" asks the directory.
- **Roles.** Without `LDAP_ADMIN_FILTER`, new people are users and an admin can promote them by hand. With it, the role is set from the directory at every sign-in, so removing someone from the admin group demotes them at their next sign-in.
- **Display names** follow `LDAP_DISPLAY_NAME_ATTR` at every sign-in.
- **Safety.** The name typed is escaped before it goes into a filter. An empty password is refused. A search that matches more than one entry is refused. Certificates are always checked (paste a private authority's certificate in the admin panel, see above). After 8 failed attempts for a name from one address, further attempts are refused for 10 minutes without asking the directory. Passwords are never logged.
- **Outages.** If the directory cannot be reached, directory people see "directory sign-in is unavailable" and local accounts are unaffected.
- **People who leave.** Every `LDAP_RECHECK_INTERVAL` (and when an admin presses "Re-check everyone now") each directory account is looked up again. Someone who is no longer found, or no longer passes `LDAP_ALLOW_FILTER`, is switched off: their sessions end at once, their open browser connections close, their IRC connections stop, and they cannot sign in. The account, networks and history stay. If they are found and allowed again, or sign in successfully, they are switched back on (sessions that were ended stay ended, they sign in again). Roles follow `LDAP_ADMIN_FILTER` at each re-check, not only at sign-in.
- **Outages never sign anyone out.** If the directory cannot be reached, a re-check changes nothing. A person whose answer is unclear (for example two entries match) is left as they are.
- **Safety stop.** If a re-check would switch off at least three people and more than half of everyone it checked, it holds and changes nothing, because that is far more likely a mistake in the settings than a real change. The admin panel lists who it would have switched off and offers "Switch them off anyway".
- **The search must find a person by their KoreChat username.** The re-check looks each person up with `LDAP_USER_FILTER` and their stored username.

The admin panel shows the current settings (never the password) and has a "Test connection" button. Give it a username to see whether that person is found, allowed and an admin.

To try this against a throwaway directory, run `make test-ldap`.

## API Endpoints

| Method | Path | Description |
|---|---|---|
| `POST` | `/api/v1/setup` | First-run admin account creation |
| `POST` | `/api/v1/auth/login` | Login |
| `POST` | `/api/v1/auth/logout` | Logout |
| `GET` | `/api/v1/auth/passkeys/config` | Whether passkeys are on (`{available}`) |
| `POST` | `/api/v1/auth/passkeys/login/begin` | Start a passkey sign-in; returns `{session, options}` |
| `POST` | `/api/v1/auth/passkeys/login/finish?session=` | Finish it with the device's answer; sets the session |
| `GET` | `/api/v1/profile/passkeys` | Your passkeys (names and dates only) |
| `GET/POST` | `/api/v1/profile/directory-move` | Whether you can move your local account to the directory / do it (`{local_password, directory_password}`) |
| `GET/POST` | `/api/v1/admin/ldap/move` | Admin: preview which local accounts the directory knows / move the chosen ones (`{user_ids, confirm: true}`) |
| `POST` | `/api/v1/profile/passkeys/begin` | Start adding one (`{password}`) |
| `POST` | `/api/v1/profile/passkeys/finish?name=` | Finish adding it with the device's answer |
| `PATCH/DELETE` | `/api/v1/profile/passkeys/:id` | Rename / remove one of your passkeys |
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

Avatars from other people need the server to offer IRCv3 metadata: `draft/metadata-2`, or the older `draft/metadata` (UnrealIRCd with the `third/metadata` module), plus `draft/metadata-notify-2` for changes. `/caps` shows what the server agreed to. KoreChat reads avatars that others publish.

**Looking at metadata yourself.** `/metadata` talks to the server's metadata module and shows its answers in the window you typed it in:

- `/metadata` alone says whether this network agreed to metadata and which capability it uses.
- `/metadata [target] list`, `get <key>...`, `set <key> [value]`, `clear`, `sync`. The target is a nick or channel and defaults to you. `set` with no value removes the key, and the value may contain spaces.
- `/metadata sub <key>...`, `unsub <key>...` and `subs` manage what the server tells you about. They always apply to you, so the target is `*`.
- Answers are shown for about 12 seconds after you ask, including from a hand-typed `/raw METADATA ...`. Updates nobody asked for (other people's avatars arriving when you join) stay silent, as before.
- What a server supports depends on its module. KoreChat only checks that metadata was agreed, and sends what you typed (after checking the key and target); if the module lacks a subcommand, its own refusal (a `FAIL METADATA` line or an error numeric) is shown. For example, a server using the older `draft/metadata` capability may reject `get`, and `list` still works.
- When a server refuses a change KoreChat made (publishing an avatar, for instance), the refusal is also written to the server log as `the server refused a metadata change`.

**Publishing your own users' avatars.** When the server agreed to metadata, KoreChat also publishes each person's uploaded picture with `METADATA * SET avatar`, so people on other clients (IRCCloud, and so on) see it next to their nick.
- Set `PUBLIC_URL` (for example `https://chat.example.org`, https only, no path) in `.env`. Without it nothing is published, and Settings, Appearance says so.
- It is on for everyone with a picture, and each person can switch it off in Settings, Appearance, "Your picture on IRC networks". Switching off takes down the picture KoreChat set.
- The published address is `PUBLIC_URL/avatars/<file>?v=<time>`. The file name contains the account's internal id, and anyone on the IRC network can open the address. The `?v=` part changes when the picture does.
- It publishes when a connection is made, when a picture is uploaded, and when the switch changes. It never clears a picture on a plain reconnect, so one set from another client is left alone.
- Your picture is not removed from the server when you delete your account or lose the connection for good; ask the network's staff, or clear it from another client.
| `GET` `POST` | `/api/v1/scheduled` | Your waiting messages, with limits and the late-message setting; or schedule one (`network_id`, `target`, `text`, `action`, `due_at`, `tz`, and for a held direct message `when_back`, `latest_at`, `on_latest`) |
| `PUT` `DELETE` | `/api/v1/scheduled/{id}` | Change a message that has not gone out, or cancel it (a finished one is cleared from the list) |
| `POST` | `/api/v1/scheduled/{id}/send` | Send it now |
| `PUT` | `/api/v1/scheduled/settings` | `late_policy`: `flag` or `send`, for messages missed during downtime |
| `GET` | `/api/v1/digest` | What you missed, ordered and capped (`?all=1` for every place), from the same read markers as `/unread` |
| `GET` | `/api/v1/unread` | Windows with unread lines, from synced read markers |
| `PUT` | `/api/v1/read-markers` | Mark a window read up to a time |
| `POST` | `/api/v1/read-markers/all` | Mark every window read |
| `GET` | `/api/v1/admin/ldap` | Directory sign-in settings in force, without secrets (admin) |
| `GET` `PUT` `DELETE` | `/api/v1/admin/ldap/settings` | Read, save, or remove the settings saved from the admin panel; the password is never returned (admin) |
| `POST` | `/api/v1/admin/ldap/settings/test` | Try settings from the request body without saving them (admin) |
| `POST` | `/api/v1/admin/ldap/recheck` | Confirm every directory account now; `?force=1` skips the safety stop (admin) |
| `POST` | `/api/v1/admin/ldap/test` | Check the directory connection, and optionally look up a username (admin) |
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
| `GET` | `/api/v1/push/config` | Whether push is available and the key a browser subscribes with |
| `PUT` `DELETE` | `/api/v1/push/subscription` | Register or update this device (`endpoint`, `keys`, `prefs`, `include_text`), or remove it |
| `POST` | `/api/v1/push/test` | Send a test push to this device and report what the push service answered |
| `GET` `PUT` | `/api/v1/notify-prefs` | Your notification settings (levels, network defaults, keywords, quiet hours), kept on the server so they follow you between devices |
| `POST` | `/api/v1/backup/export` | Download your own backup (`{history, passphrase}`) |
| `POST` | `/api/v1/backup/restore` | Restore your own backup (form upload: `passphrase`, `history`, `apply_settings`, `dry_run`, then `file` last) |
| `POST` | `/api/v1/admin/backup/export` | Download a whole-server backup; a passphrase is required (admin) |
| `POST` | `/api/v1/admin/backup/restore` | Restore a whole-server backup; also takes `existing_users` of `skip` or `merge` (admin) |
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

### Reactions, typing and replies

These travel as message tags (`+draft/react`, `+typing`, `+draft/reply`), so two things must be true: the server enabled `message-tags` for your connection, and it passes those tags on to other people. Type `/caps` in any window to see what the network's server offered and what is enabled. If `message-tags` is enabled and others still do not see your reactions, the server is not relaying the tag. UnrealIRCd, for example, needs a module or setting for `+draft/react`; check its documentation for the current name. If `message-tags` is not enabled, KoreChat says so the first time you react and keeps the reaction for you only. Reactions are live only: someone who connects later does not see earlier ones.

## IRC Commands

`CAP` `NICK` `USER` `PING` `PONG` `JOIN` `PART` `PRIVMSG` `NOTICE` `TOPIC` `NAMES` `LIST` `WHO` `WHOIS` `MODE` `AWAY` `QUIT` `KICK` `INVITE` `CHATHISTORY` `SETNAME` `OPER`
