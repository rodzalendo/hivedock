# Changelog

## 1.3.7

### Every app is checked for updates

- **Apps that keep their version in `.env` are now checked too**, such as Immich. Before, they sat under "Not checked / other" and you could miss important updates. HiveDock shows the new version and the exact line to change, and warns you about big jumps. It never edits your `.env` by itself, and "Update all" leaves these apps alone.
- **Version lines are checked properly.** With a tag like `postgres:16` or `v3`, HiveDock only looked for 17 or v4. It now also notices a newer build of the version you're on, so you may see a few more updates than before.
- **Nothing gets updated by surprise.** Pulling one image refreshes its whole stack. If that would also move an app that takes its version from `.env`, HiveDock shows you first.
- **Much faster checks** for projects with thousands of releases.
- Fixed: a version written as `$TAG`, without braces, could be overwritten in the compose file by an update.

## 1.3.6

### Your apps can heal themselves

- **Automatic undo.** Tick "If an update breaks this app, go back to the old version" on a stack. If the app crashes or fails its health check right after an update, HiveDock puts the old version back and tells you why. It's off by default, because data isn't restored: leave it off for apps that convert their database, unless you have backups.

### A safer login

- **Two-step login** with any authenticator app, plus recovery codes in case you lose your phone. Turn it on under Settings → Login.
- **Change your password** in Settings. Every other browser is logged out.
- **Activity log.** See who logged in, changed something, or opened a shell, and when. Failed logins are listed too.
- **Turn off the container shell** if you never use it.

Locked out? Run `docker exec hivedock hivedock reset-2fa` on the server, then log in with your password.

## 1.3.5

A security release. Updating is recommended.

- **Current building blocks.** HiveDock was built with an old Go version that had more than 20 known security holes in parts it uses, on an Alpine version that no longer gets fixes. Both are now current, and so are Docker Compose and the tool that checks release signatures.
- **It stays that way.** Known holes now block a build, and the published release is scanned every week.
- **More accurate download progress**, based on the real size of each image.
- Fixed: apps that use another container's network, such as qBittorrent behind gluetun, always showed "Drift" even when nothing had changed.
- Release tags can no longer be moved or deleted, and build tools are pinned to exact versions.
- Corrected the security documents, which described protections that weren't in place.

Good to know: Docker Compose went from 2.27 to 5.7. The first time you deploy or update a stack from HiveDock after this, Compose may recreate all of its containers once, even unchanged ones.

## 1.3.4

- **Check now for HiveDock itself.** Click the version number in the sidebar, or at the top on a phone, to look for a new release right away. It also shows when it last checked.
- A tab you leave open now notices new HiveDock releases without a reload.
- Fixed: if the check for a new HiveDock version failed, the app said "Up to date". It now says the check failed and why.

## 1.3.3

### Updates you can follow, and undo

- **Live progress for every stack:** waiting, pulling with a percentage, restarting, checking. It stays correct when you refresh or open HiveDock on another device.
- **Undo.** HiveDock keeps the exact old image for 7 days and one click puts it back. This restores the app, not its data, so a database already changed by the new version needs a backup.
- **Health check after each update.** An update counts as done only when the containers stay healthy.
- **Clear failures** with the reason, the log, and Retry. If HiveDock restarts halfway, the update is marked as interrupted.
- Fixed: "Update all" could show unfinished stacks as up to date, or stop showing progress after the first one finished.
- Fixed: the Updates page said "Everything up to date" before anything had been checked.
- Fixed: updating two images in the same compose file could fail on the second.

### Easier every day

- **Save & Deploy** in one click, and a warning before you lose unsaved changes.
- Search stacks, and filter by updates, drift, or not running.
- A message when a deploy or update finishes, wherever you are in the app.
- Phone layout with a bottom tab bar. You can add HiveDock to your home screen.
- More of the app is translated into Polish, German, Spanish, and French.
- Fixed: some text used the wrong font.

### Trying it out

- [Online demo](https://rodzalendo.github.io/hivedock/) with made-up data.
- [Guide for Dockge users](docs/COMING-FROM-DOCKGE.md): run both side by side.
