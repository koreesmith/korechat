# Release checklist

Work through this before tagging a release and again on the day you upgrade
a live server. Tick things off as you go. Anything that needs a real IRC
server or a real directory is marked **by hand**: the automated tests only
use fakes and throwaway services.

## 1. Before you upgrade the live server

- [ ] **Back up the database.** On the database host:
      `docker compose exec postgres pg_dump -U korechat -Fc korechat > korechat-$(date +%F).dump`
      Keep a copy off the machine. Also copy the uploads folder.
- [ ] **Rehearse the upgrade on a copy.** With that dump on a machine that
      has Docker and Go:
      `scripts/rehearse-upgrade.sh korechat-2026-12-05.dump`
      It loads the dump into a throwaway Postgres, upgrades it with this
      version, and prints row counts before and after. Every line must say
      the same number before and after, and the last line must be `PASS`.
      It never touches your live database.
- [ ] Read the environment changes in the README. New in 2.0.0: the `LDAP_*`
      settings (all optional). Nothing existing was renamed.
- [ ] Pick a quiet time. Connections to IRC drop for a minute while the
      server restarts, and replayed history fills the gap.

## 2. Upgrade

1. `git fetch && git checkout v2.0.0` (or pull the new image).
2. `docker compose up -d --build`.
3. Watch the log: `docker compose logs -f korechat`. You should see
   `store: migrations OK` and then `Listening on`. A line starting
   `migration failed` means stop and use the rollback below.

## 3. Check it worked (about 15 minutes, **by hand**)

Sign-in and accounts
- [ ] An existing local user signs in. A wrong password is refused.
- [ ] Admin panel opens and lists everyone with the right roles.
- [ ] With `LDAP_URL` set: Admin panel, Directory sign-in, Test connection
      says OK; a directory person signs in; a person not allowed is refused;
      a local admin still signs in with the directory switched off.

IRC (against your real networks)
- [ ] Every network reconnects by itself and rejoins its channels.
- [ ] Send and receive in a channel and in a direct message.
- [ ] Open a channel that has history: older lines load as you scroll up.
- [ ] Restart the server while connected: no lines are missing or doubled
      after it comes back.
- [ ] On a server with message tags: typing indicator, a reaction, a reply,
      an edit and a delete all reach another client.
- [ ] On a server without message tags: reactions still show for you, and
      nothing errors.

Everyday features
- [ ] Search finds an old message; Saved and reminders work; the mentions
      view lists your mentions.
- [ ] Read markers: read a window on one device, it shows read on another.
- [ ] Settings: change theme (try Sepia), notification options, log tools.
- [ ] Paste and drag an image; a link shows a preview.
- [ ] Phone-sized window: sidebar opens, you can send a message.

## 4. If something is wrong: roll back

1. `docker compose down`.
2. Restore the dump:
   `docker compose up -d postgres` then
   `docker compose exec -T postgres pg_restore -U korechat -d korechat --clean --if-exists < korechat-2026-12-05.dump`
3. Check out the previous tag and `docker compose up -d --build`.

Rolling back without restoring the dump is not safe: the new version adds
columns and tables that the old one does not know about, and new accounts
made by directory sign-in have no password.

## 5. Tag it

Only when the checks above pass: merge the version branch into `main`, then
tag it (for example `v2.0.0`).

## What the automated tests do not cover

Real IRC servers and their quirks, Active Directory and other real
directories, real browsers other than the one the smoke tests use, and load
with many users. List anything you find here so it can become a test.
