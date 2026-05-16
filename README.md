# myaw-cli

side project build to manage the messanger app infrastructure in cli

built (respectevely slop-engineered with claude code) with react/inc/ts/bun

## hot to use

to start run

```bash
bun run start
```

## system services + "just start all"

Besides the app services it spawns, the CLI can drive host `systemd` units
(MongoDB / Redis / Nginx by default) and bootstrap a whole dev session.

- **`J` on the Home tab — "just start all":** brings up the *required* system
  units, then the app services, then (optionally) opens the VS Code workspace.
  If a required unit can't reach `active`, the sequence **aborts** — app
  services and the editor are not launched.
- **Statuses tab:** system units show in their own section with live state
  (polled via the unprivileged `systemctl show`). `s` start/stop, `r` restart.
- **`c` on the Statuses tab:** with an app service selected, opens a new
  terminal window running `claude` in that service's directory.

### configuration

- System units, and which are `required`, live in
  `src/core/data/system-services.config.ts`. The `unit` field is also the
  allowlist — privileged calls refuse any unit not listed there.
- `openVsCode` (same file, default `false`) toggles the VS Code step of `J`;
  `myaw.code-workspace` is expected at the workspace root.
- `terminalCommand` (same file) optionally pins a terminal emulator; otherwise
  it auto-detects (`$TERMINAL` → `x-terminal-emulator` → a probe list).

### the sudo password

Starting/stopping/restarting system units needs root. The CLI prompts for your
sudo password in a masked field and **caches it in memory for the session
only** (wiped on quit; never written to argv, env, or logs — fed to `sudo -S`
on stdin). Status reads are unprivileged and never prompt.

Prefer not to type it? Grant passwordless sudo for just these units, e.g. in a
`sudoers` drop-in (`visudo -f /etc/sudoers.d/myaw`):

```
youruser ALL=(root) NOPASSWD: /usr/bin/systemctl start mongod, /usr/bin/systemctl stop mongod, /usr/bin/systemctl restart mongod
```

(the in-app prompt then simply never fires, since sudo won't ask). Quitting the
CLI never stops these units — they're shared infrastructure.
