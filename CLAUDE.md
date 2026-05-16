## Project

`myaw-cli` is a terminal app that launches and monitors the services of the Myaw chat project (the per-service repos live alongside this one in a shared workspace, e.g. `<workspace>/myaw-main-api`, `<workspace>/myaw-cli`). It spawns each configured service as a child process, captures its stdout/stderr into a log ring buffer, and renders status + logs in an Ink (React-for-terminals) UI with tabs.

Built with Bun + React 19 + Ink 7 + TypeScript.

## Scripts

- `bun run start` — launch the CLI (`src/index.tsx`)
- `bun test` — run unit tests (Bun's built-in runner)
- `bun run typecheck` — `tsc --noEmit`

## Layout

```
src/
  index.tsx                 # render(<App />) + autoStart loop + SIGINT/SIGTERM shutdown
  App.tsx                   # Services → SystemServices → Sudo → JustStart → SelectedService → Tabs → AppShell
  core/
    data/
      services.config.ts        # ServiceConfig[] (name, localPath, command, args, env, autoStart) + localPathToRoot + MAX_LOG_LINES
      system-services.config.ts # SystemServiceConfig[] (systemd units; `unit` is the allowlist key) + vsCodeWorkspacePath/openVsCode/terminalCommand
    services/
      service-manager.ts    # singleton `serviceManager`; owns one ServiceProcess per config
      service-process.ts    # Bun.spawn wrapper: env allowlist, setsid process group, SIGTERM→SIGKILL, status FSM, log emit
      contained-path.ts     # shared workspace-root containment check (lexical + realpath)
      sudo-session.ts       # the ONLY privileged choke point: `sudo -S … systemctl`, password in memory only
      system-service.ts     # systemServiceManager: per-unit FSM, unprivileged `systemctl show` polling
      launch-terminal.ts    # open a terminal emulator running `claude` in a service dir (argv-safe, shq'd path)
      launch-vscode.ts      # open `code <workspace>` detached, skip-if-already-open
      ring-buffer.ts        # fixed-capacity circular buffer for log lines
      sanitize.ts           # strips ANSI/C0/C1 control sequences from child output (escape-injection defense)
  ui/
    components/             # Header, Tabs, Footer, LogView, PasswordPrompt (masked sudo input)
    pages/                  # Home (J just-start-all / start/stop/restart), Statuses (app + system rows), Consoles (live logs)
    ui-states/              # TabsProvider, ServicesProvider, SystemServicesProvider, SudoProvider, JustStartProvider, SelectedServiceProvider
    styles/colors.ts        # shared color tokens (+ status.ts: app + system state glyph/color/label maps)
```

## Path aliases (tsconfig `paths`, baseUrl `./src`)

- `@services` → `core/services/index.ts`
- `@data` → `core/data/index.ts`
- `@components` → `ui/components/index.ts`
- `@pages` → `ui/pages/index.ts`
- `@ui-states` → `ui/ui-states/index.ts`
- `@styles` → `ui/styles/index.ts`

Each folder has a barrel `index.ts`; import from the alias, not the file.

## Service spawning model

- Workspace root resolves via `MYAW_ROOT` env var (Bun auto-loads `.env`); default is the parent of cwd. `containedPath()` rejects `localPath` that escapes the root.
- Children are spawned with `Bun.spawn` under `setsid` (when available) so SIGTERM/SIGKILL target the whole process group — needed because `npm run dev` forks more processes.
- Env is built from a small allowlist (`PATH`, `HOME`, `TERM`, `LC_*`, etc.) so shell secrets don't leak; `FORCE_COLOR=0` / `NO_COLOR=1` are forced; per-service `env` is layered on top.
- Stop is graceful: SIGTERM, 2s grace, then SIGKILL. `stopAll()` is awaited on SIGINT/SIGTERM before unmounting Ink and exiting.
- Status FSM: `idle → starting → running → (stopping → )? (exited | crashed)`.
- Logs are sanitized line-by-line through `sanitizeLogText` before hitting the buffer — never bypass it.
- LogView batches re-renders on a 60 ms timer; new subscribers should follow the same pattern (don't `setState` per log line).

## System services & privilege model

- Host `systemd` units (mongod/redis/nginx) are managed via `systemServiceManager`, separate from app-service `serviceManager`. They are **shared infrastructure: never auto-stopped on shutdown** — only explicit operator action stops them.
- `sudo`/`systemctl` are resolved by **hardcoded absolute path** (like `setsid`), never via inherited `PATH` — that's a privilege-escalation vector. Unprivileged tools (terminal emulator, `code`, `pgrep`) may use `Bun.which` since they run as the user.
- The sudo password lives **only** in `sudoSession` (memory) for the session: never in argv/env/log buffer, fed to `sudo -S` on stdin, wiped by `sudoSession.clear()` on shutdown and on auth failure. `PasswordPrompt` is the only UI that handles it. Don't route it anywhere else.
- `unit` in `system-services.config.ts` is the **allowlist** — privileged calls only ever target a configured unit; `systemctl <verb> <unit>` args are typed, never free-text.
- The only shell-string construction in the codebase is the `bash -lc` script in `launch-terminal.ts`; its sole interpolation is a `shq()`-escaped, `containedPath()`-validated directory. Keep it that way.
- "Just start all" (`JustStartProvider`) lives above `AppShell` on purpose: the password modal swaps the page out, so the orchestration state must survive a Home remount.

## UI conventions

- Three tabs in fixed order: `home`, `statuses`, `consoles`. Tab / Shift+Tab switch; arrow keys are reserved for the active page (row select, log scroll).
- `useInput` handlers always gate on `{ isActive: current === '<tab>' }` so background pages don't eat keystrokes. While the password modal is open (`useSudo().pending`), the global (`AppShell`) and `Footer` handlers also stand down so typed chars don't leak into quit/help.
- Home keys: `J` just-start-all (system → app → editor), `S` start-all (app only), `X`/`R` stop/restart-all. Statuses: `↑/↓` span app + system rows, `s`/`r` act on the selected row (system rows trigger the sudo flow), `c` opens a Claude terminal for the selected app service.
- Quit: `q` (immediate) or Escape twice within 2 s. Both call `stopAll()` before `exit()`.
- All colors come from `@styles` `colors` — don't hardcode hex in components.

## Tests

`core/services/` has unit tests for `ring-buffer`, `sanitize`, `sudo-session` (password-on-stdin / auth-failure handling, `Bun.spawn` spied), `launch-terminal` (`shq` injection + per-emulator `buildArgv`), and `system-service` (`parseShow`). UI is untested by design (no ink-testing-library). Tests use Bun's runner (`bun test`), not Jest/Vitest. Pure helpers are `export`ed for direct file-path import in tests (not re-exported via barrels).

## Using Bun

Default to Bun, not Node.

- `bun <file>` instead of `node <file>` / `ts-node <file>`
- `bun test` instead of `jest` / `vitest`
- `bun install`, `bun run <script>`, `bunx <pkg>`
- `bun build <file>` instead of webpack/esbuild
- Bun auto-loads `.env` — do not add `dotenv`.

For Bun API details, see `node_modules/bun-types/docs/**.mdx`.
