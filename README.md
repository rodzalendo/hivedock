<p align="center">
  <img src="web/public/favicon.svg" width="72" alt="HiveDock logo" />
</p>

<h1 align="center">HiveDock</h1>

<p align="center"><b>The Docker Compose manager with an undo button.</b></p>

<p align="center">
  Update your apps without fear, and get a dashboard that builds itself.<br/>
  One container. Your compose files stay plain files on your disk.
</p>

<p align="center">
  <a href="https://rodzalendo.github.io/hivedock/"><b>Try the demo</b></a> ·
  <a href="#install"><b>Install</b></a> ·
  <a href="docs/COMING-FROM-DOCKGE.md"><b>Coming from Dockge?</b></a>
</p>

<p align="center">
  <img src="docs/screenshots/update-undo.gif" alt="Updating five stacks with live progress. One release is broken, HiveDock says why, and one click brings the old version back." width="900" />
</p>

---

## Updates you can trust

- **You decide.** HiveDock finds new versions and shows the exact line it will change. Nothing updates until you click.
- **You see what's happening.** Every stack shows waiting, pulling with a percentage, restarting, then checking. Refresh the page or open it on your phone and it's still right.
- **It checks the app came back.** An update only counts as done once the containers stay up and their health checks pass. If not, you get the reason, the log, and a Retry button.
- **You can undo it.** HiveDock keeps the exact old image for 7 days, and one click puts it back, even for `:latest`.
- **Or let it undo itself.** Tick one box on a stack, and if an update breaks it, the old version comes back without you. Off by default.

Undo restores the app, not its data. If a new version already changed its database, the old one may not start, so keep backups of what matters.

It works with Docker Hub, GHCR, LinuxServer, Quay, and other v2 registries, including private ones. It stays on your version track (`16-alpine` never becomes `17-bookworm`), and changes only the `image:` line, so your comments and formatting survive. Apps that keep their version in `.env`, like Immich, are checked too: HiveDock shows the line to change and leaves the edit to you.

## A dashboard that builds itself

![Home](docs/screenshots/home1.png)

Your apps appear with icons and links, read from your compose files and running containers. No dashboard config to write. Rename, group, reorder, or hide cards in the browser. Apps behind a VPN container such as gluetun get their links worked out too, and existing `homepage.*` labels are understood.

## Your stacks, your files

![A stack](docs/screenshots/stacks1.png)

- Edit compose and `.env` with validation, then **Save & Deploy** and watch the output live.
- Start, stop, restart, read logs, or open a shell in a container.
- Paste a `docker run` command and get a compose file.
- See when a running container no longer matches its file.
- Containers HiveDock didn't create are listed too, read-only.

Nothing is copied into a database. Remove HiveDock and every stack keeps running.

## On your phone

<p align="center"><img src="docs/screenshots/phone.png" alt="Home, a stack, and updates on a phone" width="760" /></p>

Add it to your home screen from the browser menu. Over plain `http://` Android may only create a shortcut; behind HTTPS it installs like an app.

## More than one machine

Run a small `hivedock agent` on each extra machine and manage its stacks from the same place. The agent connects out to HiveDock, so it needs no open port and never exposes its Docker socket. For now the dashboard, update checks, and Undo cover the main machine only. [How it works](docs/MULTIHOST.md).

## Install

Save this as `compose.yaml`:

```yaml
services:
  hivedock:
    image: ghcr.io/rodzalendo/hivedock:latest
    container_name: hivedock
    restart: unless-stopped
    ports:
      - "5001:5001"
    environment:
      - STACKS_DIR=/opt/stacks
      - DATA_DIR=/app/data
      - PUBLIC_HOST=192.168.1.50:5001   # the address you open HiveDock at
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
      - ./data:/app/data
      - /opt/stacks:/opt/stacks         # must be the same path on both sides
```

1. Start it: `docker compose up -d`
2. Get your one-time setup token: `docker logs hivedock 2>&1 | grep setup_token`
3. Open `http://<your-server>:5001`, paste the token, and create your account.

Your stacks are already there. Each one is a folder with a compose file, like `/opt/stacks/jellyfin/compose.yaml`.

HiveDock updates itself from the sidebar. `:latest` is the newest release, `:X.Y.Z` pins one.

## How it compares

Checked against each project's public docs in December 2026. "Not documented" means I couldn't find it, not that it's impossible. Corrections are welcome.

| | HiveDock | Dockge | Arcane | Dockhand | Portainer CE |
|---|---|---|---|---|---|
| Compose files stay plain files | Yes | Yes | Yes | Yes | In its own data folder |
| More than one machine | Yes, with an agent | Yes, since 1.4 | Yes, with an agent | Yes | Yes |
| Finds new versions and applies them | Yes | Pulls on request | Yes | Yes | Business Edition |
| One-click undo of an update | Yes | Not documented | Not documented | Not documented | Not documented |
| App start page with links | Yes, automatic | Not documented | Not documented | Not documented | Not documented |
| Licence | MIT | MIT | BSD-3-Clause | BSL 1.1 | zlib |

HiveDock is the smaller tool. If you want image vulnerability scanning, look at Arcane or Dockhand. If you want teams and roles, look at Portainer.

## Themes and languages

![The six themes](docs/screenshots/themes.png)

Six themes. English, Polish, German, Spanish, and French.

## Security

- HiveDock uses the Docker socket, which is as powerful as root. Keep it on your home network or behind a proxy with its own login.
- No analytics and no telemetry. It contacts only the registries your stacks use, GHCR for its own updates, and the icon library.
- Releases are signed, and HiveDock verifies the signature before updating itself.
- Login is always on, with optional two-step login using any authenticator app. For single sign-on, see the settings below.
- An activity log shows who logged in, changed something, or opened a shell. You can turn the container shell off.
- Known security holes block a build, and the published release is scanned again every week.

More in [THREAT_MODEL.md](THREAT_MODEL.md) and [SECURITY.md](SECURITY.md). There's also a [locked-down setup](deploy/compose.hardened.yaml).

## Settings

| Variable | Default | What it does |
|---|---|---|
| `STACKS_DIR` | `/opt/stacks` | Folder with your stacks. Same path inside and outside the container. |
| `DATA_DIR` | `/app/data` | Where HiveDock keeps its own settings. |
| `PORT` | `5001` | Port to listen on. |
| `PUBLIC_HOST` | request host | Address used for dashboard links. |
| `CHECK_INTERVAL` | `30m` | How often to look for updates. `off` disables it. |
| `ADMIN_USER` / `ADMIN_PASSWORD_FILE` | unset | Create the account without the setup token. |
| `AUTH_TRUSTED_HEADER` | unset | Header with the logged-in user, for Authelia, authentik, or Caddy. |
| `AUTH_TRUSTED_PROXY_CIDRS` | unset | Networks that proxy sits in. Required with the header above. |
| `AGENT_TOKEN` | unset | Shared token for other machines. You can also create one in Settings → Hosts. |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, or `error`. |

Behind a reverse proxy, forward `X-Forwarded-Proto` and allow WebSocket upgrades on `/api/ws`.

You can also set a card's details with labels:

```yaml
labels:
  hivedock.name: My App
  hivedock.group: Media
  hivedock.icon: jellyfin        # dashboard-icons name or an image URL
  hivedock.url: https://app.lan
  hivedock.hidden: "true"
```

## Built with Claude

HiveDock's code, tests, and docs were written with [Claude](https://claude.com), and I run it on my own server. You don't have to take that on trust: the [tests](.github/workflows/ci.yml) run on every change, releases are [signed](.github/workflows/release.yml), and the [threat model](THREAT_MODEL.md) says what it can and can't protect you from.

[Architecture](docs/ARCHITECTURE.md) · [Changelog](CHANGELOG.md) · [MIT licence](LICENSE)
