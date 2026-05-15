# myaw-cli — Review

## What it does

A terminal UI (Ink + React) that launches the services of the Myaw Chat project as
child processes, displays their status, and streams their logs into per-service tabs.

- `src/index.tsx` renders the Ink `<App />` and auto-starts any service whose
  config has `autoStart: true`. On SIGINT/SIGTERM it stops all services.
- `src/core/data/services.config.ts` is the in-code service registry. Each entry
  has `command`, `args`, `localPath` (relative to a hardcoded root), optional
  env, and a URL.
- `src/core/services/service-process.ts` wraps one child process: spawns it via
  `Bun.spawn(['setsid', cmd, ...args], …)`, pipes stdout/stderr through a naive
  ANSI stripper into a `RingBuffer<LogLine>`, exposes log/status listeners, and
  kills the process group on stop (SIGTERM → 2s grace → SIGKILL).
- `src/core/services/service-manager.ts` is a singleton registry of
  `ServiceProcess` instances keyed by name with start/stop/restart helpers.
- UI: three tabs (`home`, `statuses`, `consoles`). `Home` has start/stop/restart
  all. `Statuses` lists each service with status glyph, pid, uptime, URL.
  `Consoles` shows the active service's log via `LogView`, with keyboard scroll
  and clear.

---

## Findings

Ordered by severity. Items marked **security** are exploitability-relevant;
the rest are correctness, portability, or robustness bugs.

### 1. Terminal escape injection from child stdout/stderr — **security**

`service-process.ts:25` strips a subset of CSI / OSC sequences with a regex, but
not all of them. DCS (`ESC P …`), SOS (`ESC X …`), PM (`ESC ^ …`), APC
(`ESC _ …`), and OSC sequences terminated by ST (`ESC \`) instead of BEL are
not stripped. Single-character `ESC` controls (`ESC c` full reset, `ESC #8`
fill screen, etc.) are also not stripped, and the regex only matches OSC if it
ends in BEL.

Each log line is rendered as Ink `<Text>`, which writes raw bytes to the TTY.
If a service's output ever contains attacker-controlled data (HTTP request
bodies, usernames, log fields, error messages), an attacker can inject:

- Window title changes (`OSC 0 ; … BEL`)
- Clipboard writes in supporting terminals (`OSC 52`)
- Hyperlinks pointing anywhere (`OSC 8 ; ; URL ST`)
- Full screen reset / cursor jumps
- Some terminals historically executed pasted text via DCS or had
  command-injection bugs through OSC.

This is the most realistic real-world risk in this codebase, since the whole
point is to view third-party server logs.

**Fix:** replace the hand-rolled regex with a well-maintained sanitizer
(strip all C0/C1 controls except `\t`, `\n`; strip everything from `ESC` to a
terminator). The `strip-ansi` package or a stricter regex covering OSC/DCS/SOS/PM/APC
terminators (`` or `\\`) is the minimum bar.

### 2. Hardcoded absolute path to the workspace

`services.config.ts:12` pins `localPathToRoot` to
`/home/illya/GitHub/romanenkois/myaw-chat`. The CLI is unusable for anyone else
and breaks the moment the repo is moved.

**Fix:** resolve relative to `process.cwd()` or the CLI's own location, or
read from an env var (`MYAW_ROOT`) with a sensible default. Bun auto-loads
`.env`, so a project-local `.env` is the lightest path.

### 3. Whole `process.env` is forwarded to every child — **security (low)**

`service-process.ts:69` spreads `process.env` into the child env. That includes
anything in the parent's environment (AWS keys, GH tokens, shell history paths,
SSH agent sockets) regardless of whether the spawned service needs it. Fine for
trusted local dev; risky if a service ever logs `process.env` or sends it to a
crash reporter.

**Fix:** pass an allowlisted base env (PATH, HOME, USER, LANG, TERM, NODE_ENV)
plus the per-service `env`. Document an "inherit all" escape hatch if needed.

### 4. `setsid` is hard-required and Linux/BSD-only

`service-process.ts:64` prepends `setsid` to every command. On Windows it
doesn't exist at all; on stock macOS it's not in PATH (it ships in `util-linux`
via brew). The `try/catch` around `Bun.spawn` catches sync throws, but a
missing binary typically surfaces as an async non-zero exit, not a thrown
error — so the service will appear to "crash" with no clear reason.

**Fix:** detect platform and either skip `setsid` (Bun can manage the process
group itself via `subproc.kill()`), or fall back when `setsid` isn't on PATH.
Surface spawn failures distinctly from runtime crashes in the UI.

### 5. `LogView` keeps a duplicate copy of every log line

`LogView.component.tsx:19,30-35` maintains its own `lines` state, growing by
one per log event, capped only when it hits `proc.buffer.capacity`. Combined
with `RingBuffer<LogLine>` already holding up to 5000 lines, you pay 2× memory
and 2× allocations per line, and every log event runs `setState(prev =>
prev.slice())` — that's O(n) copy of up to 5000-element arrays per line. A
chatty service (Vite/Next dev server) can produce hundreds of lines/sec and
will stall React.

**Fix:** drop the local copy. Re-read `proc.buffer.toArray()` either on a
throttled tick (e.g., 60ms) or via a forced re-render counter. Coalesce log
listeners the way `ServicesProvider` already coalesces `lineCount` updates.

### 6. `c` clear in LogView clears state, not the buffer

`LogView.component.tsx:70-74` resets local `lines` but leaves
`proc.buffer` untouched. On next tab switch the cleared lines reappear. Either
plumb a `buffer.clear()` through, or remove the shortcut.

### 7. Global `useInput` in `<Tabs>` swallows arrow keys on every page

`Tabs.component.tsx:8-13` registers `useInput` with no `isActive`, so
left/right arrow always advances tabs. `Consoles` uses `[`/`]` to switch
service, but if a future page wanted left/right for anything else it would
conflict. Today it's benign; flag it so the next page author doesn't get bit.

**Fix:** gate `Tabs` input to "anywhere" intentionally (e.g., key.tab only)
and let pages own arrow keys, or scope arrows to a specific focus state.

### 8. `start()` is not actually idempotent across rapid calls

`service-process.ts:48-49` guards on `status === 'starting' | 'running'`, but
the guard is set inside `setStatus('starting')` a few lines later. Two
synchronous calls in the same tick both pass the guard and spawn two processes.
Not currently triggered by the UI (each control is debounced by re-render) but
worth tightening to a synchronous flag.

### 9. Path-traversal hardening for `localPath`

`service-process.ts:55` does `join(localPathToRoot, this.config.localPath)`.
Today the config is in-code, so this is theoretical. If the config is ever
read from a file or env, a `localPath` of `../../etc` would escape the root.
Add a containment check (`resolved.startsWith(localPathToRoot + sep)`) before
shipping any config loader.

### 10. `\r` is left in log lines

`service-process.ts:163` splits on `\n` only. CRLF output (common from
Windows-style tools) leaves a trailing `\r` on every line, which renders as a
stray character or as cursor-return inside Ink's `<Text>` and can visually
collapse lines on top of each other.

**Fix:** `line.replace(/\r$/, '')` before `emit`, or split on `/\r?\n/`.

### 11. Status flicker / partial state on stop

`stop()` sends SIGTERM, waits up to 2s, then SIGKILL. Status is only updated
inside `subproc.exited.then(...)` (the handler installed in `start()`), so
during the 0-2s window the service still shows as `running`. Users will mash
`s` again. Consider adding a `stopping` status, or at minimum disable the
control while `stopPromise` is in flight.

### 12. `Tabs` import path is inconsistent

`Tabs.component.tsx:3` imports from `ui/ui-states` rather than the `@ui-states`
alias used everywhere else. Works because of `baseUrl: ./src`, but breaks the
convention and any future alias-only tooling.

### 13. No quit keybinding

The only way to exit cleanly is Ctrl-C. A `q` (or Ctrl-Q) handler that calls
the same `shutdown(0)` path from `index.tsx` would be friendlier and makes the
intent explicit in the UI footer.

### 14. No tests

No `*.test.*` files in the repo. The pieces most worth covering: `RingBuffer`
(off-by-one prone), `stripAnsi` (and whatever replaces it for #1), and
`ServiceProcess` state transitions. `bun test` is already the project's
documented runner.

### 15. Minor

- `LogView.component.tsx:93` uses `${line.ts}-${i}` as React key. Two lines
  emitted in the same millisecond at the same index collide on remount; in
  practice fine, but `crypto.randomUUID()` once at emit time is cheap and
  removes the footgun.
- `Statuses.page.tsx:37` `const [, force] = useState(0)` + a 1s interval is a
  common pattern but spams the reconciler when nothing changed. Compute the
  uptime string from a single shared ticker in context.
- `package.json` declares `"license": "Apache-2.0"` but `"private": true`
  with no `"version"`. Pick one story (publishable vs internal).
- `ANSI_PATTERN` is built with `new RegExp(...)` from concatenated strings;
  a literal `/…/g` would be just as readable and one less thing to
  escape-juggle.

---

## Suggested order of fixes

1. Sanitize child output before rendering (#1, #10) — security and visible
   correctness, low effort.
2. Make the workspace root configurable (#2) — blocks anyone else from running it.
3. Trim env propagation (#3) and make `setsid` optional (#4) — portability +
   small attack-surface reduction.
4. Collapse `LogView`'s duplicate state (#5) and fix clear semantics (#6) —
   perf and a user-visible bug.
5. Everything else as time allows; #7, #11, #13 are quality-of-life.
