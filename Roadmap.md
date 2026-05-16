# myaw-cli — Roadmap (Cycle 2: system services, magic start, Claude terminal)

> **Status: implemented.** All phases (F1–F6, P1.1–P1.4, P2.1–P2.5) landed.
> `bun run typecheck` clean; `bun test` 49/49 green. See the commit for the
> diff and the independent review for follow-ups.

This cycle adds three capabilities on top of the Phase 0/1 foundation:

1. **System service control** — manage host `systemd` units (mongod, redis, nginx,
   …) from the CLI: start / stop / restart via `systemctl`.
2. **"Just start all" magic button** — one key that brings up system services,
   then the app services, then (optionally) opens the editor.
3. **Open Claude in a new terminal** — from the Statuses page, select a service
   and launch a new terminal window with `claude` running in that service's path.

Same task format as the prior plan: each task has **What / Scope / Dispatch / Why**.

## Dispatch legend

- **Foundation** — introduces or renames shared symbols (types, modules,
  exports, providers). Must land before dependents. One agent at a time.
- **Parallel-safe** — single file or disjoint subtree. Concurrent once its
  foundation deps are met.
- **Serialize-on-file** — multiple tasks edit the same hot file
  (`service-process.ts`, `services.config.ts`). Bundle or sequence.

---

## Decisions (locked for this cycle)

These were settled up front; tasks below assume them.

- **Privilege model:** `systemctl` start/stop/restart run through `sudo -S`,
  password supplied by a **TUI prompt**. The password is **cached in memory for
  the session** and cleared on quit. Status reads (`systemctl is-active`) are
  **unprivileged** — no prompt needed just to see state.
- **Statuses page:** system services appear there too, in a **separate,
  visually distinct section** below the app services, individually controllable.
- **Magic button:** a **new key** (`J`) alongside `S`/`X`/`R`. Opening VS Code
  is **config-gated** and **skipped if an instance for the workspace is already
  open**.
- **On failure:** if a *required* system service fails to come up, **abort the
  sequence** — do not start app services, do not open the editor; surface the
  error prominently.
- **Terminal emulator:** resolved with **zero config** — `$TERMINAL` →
  `x-terminal-emulator` → probe list → optional config override. The launched
  terminal runs `claude` in the service's resolved path and the **shell stays
  open** after `claude` exits.
- **VS Code workspace:** `myaw.code-workspace` lives at the **workspace root**
  (`localPathToRoot`).
- **Shutdown:** quitting the CLI must **not** stop host system services (they
  are shared infrastructure). `stopAll()` continues to target only spawned app
  children. The sudo password is wiped from memory on quit.
- **Graceful degradation:** on a host without `systemd`/`systemctl` (or
  non-Linux), the system-services section and the system phase of `J` are
  hidden/disabled with a clear note rather than erroring.

---

## Phase 0 — Foundation (sequential, must come first)

### F1. Data model: system services + cycle settings
- **What:** Add to `core/data` (new file `system-services.config.ts`, re-exported
  via the `@data` barrel):
  - `SystemServiceConfig { name: string; unit: string; description?: string;
    required?: boolean }` — `required: true` units gate the magic-button abort.
  - `systemServicesConfig: SystemServiceConfig[]` seeded with `mongod`,
    `redis`/`redis-server`, `nginx`.
  - Settings block (or extend an existing one): `vsCodeWorkspace` (default
    `myaw.code-workspace`, resolved against `localPathToRoot`), `openVsCode`
    (boolean, default off), optional `terminalCommand` override.
- **Scope:** `core/data/system-services.config.ts`, `core/data/index.ts`.
  Touches the same barrel as other `@data` work — coordinate.
- **Dispatch:** **Foundation**.
- **Why:** every other task imports these types/values.

### F2. `SudoSession` — in-memory privileged-command runner
- **What:** New `core/services/sudo-session.ts` exporting a singleton with
  `setPassword(pw)`, `hasPassword()`, `clear()`, and
  `runPrivileged(argv: string[]): Promise<{ code, stdout, stderr }>` that spawns
  `sudo -S -p '' -- <absolute systemctl> <argv…>`, feeding the cached password on
  **stdin only** (never argv, never env, never the log buffer). Absolute-path
  resolution for `sudo` and `systemctl` mirrors the existing `SETSID_PATH`
  hardening (`/usr/bin`, `/bin`; ignore inherited `PATH`). On auth failure,
  return a typed error so the UI can re-prompt; `clear()` zeroes the reference.
- **Scope:** new file + `@services` barrel; consumed by F3.
- **Dispatch:** **Foundation**.
- **Why:** central, security-sensitive choke point — must exist before any
  privileged action and be reviewed once, not per-call.

### F3. `SystemServiceManager` core
- **What:** New `core/services/system-service.ts` + `SystemServiceManager`
  singleton (parallel to `serviceManager`). Per-unit state machine
  `unknown → active | inactive | failed | activating | deactivating`. Status via
  unprivileged `systemctl is-active --quiet <unit>` (and `is-enabled` for
  display); polled on a timer (e.g. 3 s) and refreshed immediately after an
  action. `start/stop/restart(name)` validate the unit against the configured
  allowlist (no arbitrary unit injection), then call `SudoSession.runPrivileged`.
  Event model (`onStatus`/`onLog`) matching `ServiceProcess` so the UI can
  subscribe the same way. **Never** auto-stop on shutdown.
- **Scope:** new file + `@services` barrel.
- **Dispatch:** **Foundation** (depends on F1, F2).
- **Why:** the Statuses section and the magic button both build on this.

### F4. Terminal launcher core
- **What:** New `core/services/launch-terminal.ts` exporting
  `launchClaudeTerminal(servicePath: string)`. Resolution order: `$TERMINAL` →
  `x-terminal-emulator` → probe list (`kitty`, `alacritty`, `wezterm`,
  `gnome-terminal`, `konsole`, `xfce4-terminal`, `foot`, `xterm`) →
  `terminalCommand` config override. Emit a clear error (no throw into UI) when
  none found or on non-graphical sessions. Path validated via the existing
  `containedPath()` before use. Inner command keeps the shell alive, e.g.
  `bash -lc 'cd <q-path>; claude; exec bash'` with the path shell-quoted; argv
  arrays everywhere, no string-built shell from untrusted input.
- **Scope:** new file + `@services` barrel.
- **Dispatch:** **Foundation**.
- **Why:** the Statuses `c` action depends on it; the emulator-family argv
  matrix is fiddly and shared.

### F5. UI state: providers, password modal, spanning selection
- **What:**
  1. `SystemServicesProvider` + `useSystemServices()` mirroring
     `ServicesProvider`, subscribed to `SystemServiceManager`.
  2. `PasswordPrompt` modal component + provider: Ink masked input, resolves a
     pending `requestPassword()` promise; on submit calls
     `SudoSession.setPassword`. Used lazily on the first privileged action.
  3. Extend the selected-service context so Statuses selection spans **app rows
     then system rows** (or a tagged union), keeping arrow-key navigation
     correct across the two sections.
  4. `shutdown()` also calls `SudoSession.clear()`.
- **Scope:** `ui/ui-states/*` (new files + barrel), `ui/components/*` (new
  modal), `src/shutdown.ts`. Spans the React boundary.
- **Dispatch:** **Foundation** (after F2/F3).
- **Why:** feature tasks assume these providers, the modal, and a
  two-section selection model already exist.

### F6. Keybinding & Help plumbing
- **What:** Register the new keys and document them: `J` (Home — just start
  all), `c` (Statuses — open Claude terminal). Update `Help.component.tsx`,
  Footer hints, and the per-page `useInput` gating so the new keys don't leak
  across tabs.
- **Scope:** `ui/components/Help.component.tsx`, `Footer.component.tsx`, page
  `useInput` handlers (light touch; the handlers themselves land in Phase 1).
- **Dispatch:** **Foundation**.
- **Why:** keeps the keymap centralized so parallel feature tasks don't each
  reinvent hints.

---

## Phase 1 — Features (parallel-safe after foundation)

### P1.1. Statuses page — system services section
- **What:** Below the app-service rows, render a labeled "System services"
  section: per-unit row with state glyph/color (reusing `@styles` tokens, add
  `active`/`inactive`/`failed` mappings if missing), `is-enabled` hint, and
  `s` (start/stop toggle) / `r` (restart) routed to `SystemServiceManager`.
  First privileged keystroke triggers the password modal (F5), then proceeds.
- **Scope:** `ui/pages/Statuses.page.tsx`, `ui/styles/status.ts` (new state
  tokens only).
- **Dispatch:** **Parallel-safe**.
- **Why:** the selected decision — visible, separate, controllable.

### P1.2. Statuses page — open Claude in a new terminal (`c`)
- **What:** When an **app-service** row is selected, `c` calls
  `launchClaudeTerminal()` with that service's resolved path. No-op with a
  brief inline note for system-service rows (no path) or when no emulator is
  found.
- **Scope:** `ui/pages/Statuses.page.tsx` (input handler + small status line).
- **Dispatch:** **Parallel-safe** (coordinate with P1.1 — same file; bundle or
  sequence).
- **Why:** the second requested feature.

### P1.3. Home page — "Just start all" (`J`)
- **What:** New `ControlRow` with key `J`. Sequence:
  1. Ensure prompt for password if any required system unit isn't active.
  2. Start required system services; wait until `is-active` (bounded timeout).
  3. **If any required unit fails → abort:** show a prominent error, do **not**
     start app services or VS Code.
  4. On success, `startAll()` the app services.
  5. If `openVsCode` and no existing instance for the workspace, launch
     `code <root>/myaw.code-workspace` (P1.4).
  Progress/abort feedback rendered inline (spinner + per-step status), reusing
  the existing in-flight UI patterns.
- **Scope:** `ui/pages/Home.page.tsx`; orchestration helper may live in
  `@services`.
- **Dispatch:** **Parallel-safe** (own file).
- **Why:** the headline feature; abort-on-failure is the locked behavior.

### P1.4. VS Code launcher + skip-if-open
- **What:** Helper to launch `code <workspace>` detached with the env
  allowlist, absolute-path resolution for `code`. "Already open" detection is
  best-effort (e.g. a running `code` process bound to that workspace path);
  when detected, skip silently with a system-log note.
- **Scope:** new helper in `core/services` (or fold into the P1.3
  orchestration helper) + `@services` barrel.
- **Dispatch:** **Parallel-safe**.
- **Why:** config-gated, skip-if-open — the locked decision.

---

## Phase 2 — Hardening, tests, docs

### P2.1. Security review of the privilege path
- **What:** Verify the password is memory-only: never in argv, env, the log
  ring buffer, `emit('system', …)`, error messages, or crash output; wiped on
  `shutdown()` and on auth failure. Confirm unit-name allowlist blocks
  injection, and `sudo`/`systemctl`/`code`/terminal binaries are resolved
  without honoring a poisoned `PATH` (mirror `SETSID_PATH`).
- **Scope:** review across F2–F4, P1.4. Run `/security-review`.
- **Dispatch:** **Serialize** (gates release of this cycle).

### P2.2. Command-injection audit — terminal & systemctl
- **What:** All external invocations use argv arrays; the only shell use
  (keep-shell-open wrapper) is built from a shell-quoted, `containedPath()`-
  validated path with no other interpolation. Per-emulator argv matrix tested.
- **Scope:** F4, P1.2.
- **Dispatch:** **Parallel-safe**.

### P2.3. Tests
- **What:** `bun test` units (spawn mocked): systemctl argv construction,
  `sudo -S` feeds password on stdin (not argv), unit-name allowlist rejection,
  terminal argv builder per emulator family, magic-button abort logic when a
  required unit fails. No UI runtime tests (consistent with current suite).
- **Scope:** new `*.test.ts` beside the modules.
- **Dispatch:** **Parallel-safe**.

### P2.4. Graceful degradation & error UX
- **What:** No `systemctl` / non-Linux: hide the system section and the system
  phase of `J` with a one-line explanation. Clear messaging for: wrong sudo
  password (re-prompt), no terminal emulator found, VS Code binary missing,
  required-unit timeout.
- **Scope:** F3, F4, P1.1, P1.3.
- **Dispatch:** **Parallel-safe**.

### P2.5. Docs
- **What:** Update `CLAUDE.md` (new `core/services` modules, system-service
  model, "shutdown never stops system units", new keymap `J`/`c`) and
  `README.md` (system-service config, the optional NOPASSWD-free flow, VS Code
  flag). Note the sudoers alternative for users who prefer it.
- **Scope:** `CLAUDE.md`, `README.md`.
- **Dispatch:** **Parallel-safe** (do last).

---

## Open questions / deferred

- **Password caching with timeout** was considered and dropped in favor of
  whole-session caching; revisit if a session-long cache feels too loose.
- **System-service row in selection model:** if spanning selection proves
  awkward, fall back to a dedicated focus toggle between the two sections.
- **VS Code "already open" detection** is heuristic; acceptable for a dev tool,
  but note the false-negative (it may re-focus/re-open in rare cases).
