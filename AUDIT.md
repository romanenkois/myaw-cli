# myaw-cli — Consolidated Audit Report

Three independent agents reviewed the project. Findings below are grouped first by **type** (vulnerabilities/bugs → style → UI), then by **severity** within each. File:line citations come from each agent's own walkthrough — verify before acting.

---

## 1. Vulnerabilities & Bugs

### Security

**[HIGH] Unbounded `carry` buffer → stdout-driven OOM**
- `core/services/service-process.ts:280-285`
- `pipeStream` accumulates a `carry` string with no cap until a newline arrives. A child that streams large data without `\n` exhausts memory.
- Fix: cap `carry.length` (e.g. force-emit at 64 KiB).

**[MEDIUM] `ESC ESC <introducer>` partially mis-parsed in sanitizer**
- `core/services/sanitize.ts:55-99`
- After `i += 2`, the parser drops a legitimate second ESC silently. Not exploitable today (no ESC byte leaves the sanitizer) but violates the file's own "drop only the unclassifiable" rule and is a likely future bypass surface.
- Fix: when `next === ESC`, set `i += 1` so the second ESC reprocesses as an introducer. Add a test for `ESC ESC ] 0;… BEL`.

**[LOW] CSI parser ignores ECMA-48 parameter/intermediate ranges**
- `core/services/sanitize.ts:60-66`
- Eats bytes until any final, so malformed `ESC [ <garbage> X` deletes visible content. Correctness, not injection.

**[LOW] `containedPath` is lexical only — symlink escapes are possible**
- `core/services/service-process.ts:74-83`
- `path.resolve` doesn't follow symlinks; a `localPath` symlinked outside the root passes the check.
- Fix: `realpathSync` both target and root before comparing.

**[LOW] `setsid` resolved via inherited `PATH`**
- `core/services/service-process.ts:65-72`
- PATH-poisoning gives the attacker `setsid` — and therefore arbitrary code execution under the user.
- Fix: hardcode `/usr/bin/setsid` and `/bin/setsid`.

### Functional bugs

**[HIGH] Restart relies on microtask FIFO ordering**
- `core/services/service-process.ts:180-186` & `219-222`
- `restart()` awaits `stop()` (which awaits `proc.exited`); the cleanup of `this.proc/pid/status` lives in a sibling `.then` on the same promise. Happens to fire first today; any future microtask wrapping breaks it. `start()`'s guard then silently no-ops the restart.
- Fix: have the exit handler resolve an internal `exited` promise *after* state is cleaned; have `stop`/`restart` await that, not `proc.exited`.

**[HIGH] Operator-initiated stop is reported as `crashed`**
- `core/services/service-process.ts:180-186`
- SIGTERM exits with code 143 → handler picks `crashed` → red in UI. User-initiated stops indistinguishable from real crashes.
- Fix: set `requestedStop=true` in `stop()`; pick `exited` (or new `stopped`) when the flag is set.

**[HIGH] `stop()` is a no-op while status is `starting`**
- `core/services/service-process.ts:189-192`
- Guarded by `!this.proc`, not by FSM. Zero-window today (start is sync) but a SIGINT on the auto-start tick already hits it; any future `await` in `start()` widens the window to a leak.
- Fix: queue a pending-stop flag synchronously.

**[HIGH] Stale exit handler can stomp a fresh spawn**
- `core/services/service-process.ts:180-186`
- The handler captures `subproc` but writes `this.proc = undefined` without checking `this.proc === subproc`. After fast stop→start, a late exit nukes the new run.
- Fix: guard the writes with `if (this.proc === subproc)`.

**[MEDIUM] No `.catch` on `subproc.exited.then(...)`**
- `core/services/service-process.ts:180`
- Any rejection becomes an unhandled-rejection process kill.

**[MEDIUM] `pipeStream` rejections leak**
- `core/services/service-process.ts:177-178, 269-291`
- Called without `await`/`.catch`; a throwing listener takes down the synchronous fanout (later listeners miss the line) and also surfaces an unhandled rejection.
- Fix: try/catch each listener invocation; attach `.catch` at the call site.

**[MEDIUM] Reader lock never released**
- `core/services/service-process.ts:273-291`
- `stream.getReader()` with no `try/finally { reader.releaseLock() }`.

**[MEDIUM] Signal-kill loses signal info**
- `core/services/service-process.ts:93, 181` + `ui/pages/Statuses.page.tsx:97-101`
- `exitCode = code ?? undefined`; signal-terminated children → `code` is `null` → status `crashed` with no `exitCode` and no `pid` → detail column is empty.
- Fix: track `exitSignal` separately and surface it.

### Reliability

**[HIGH] `r` is unguarded in Consoles/Statuses**
- `ui/pages/Consoles.page.tsx:35-37`, `Statuses.page.tsx:67-69`
- No status check, unlike `s`. Mashing `r` during `stopping` queues N restarts and floods system logs.
- Fix: mirror the `s` guard.

**[HIGH] Footer quit ≠ `index.tsx` shutdown — no shared lock**
- `Footer.component.tsx:12-28` vs `index.tsx:12-25`
- Footer's path uses Ink's `exit()` + a local flag; `shuttingDown` in `index.tsx` is never set, so a SIGINT after `q` runs `stopAll()` again concurrently with the Ink unmount.
- Fix: export a shared `shutdown()` from `index.tsx` and have Footer call it.

**[MEDIUM] Footer quit doesn't call `process.exit`**
- `Footer.component.tsx:16-27` — relies on the event loop draining; any leaked timer/raw-mode handle leaves the process hung after the UI is gone.

**[MEDIUM] Without `setsid`, group kill silently falls back to single PID**
- `core/services/service-process.ts:62-72, 134-147, 244-267`
- macOS without `brew install util-linux`, or minimal containers, orphan all forked children (Vite, tsx, etc.) — ports stay bound.
- Fix: use Bun's `detached: true` to create a process group on platforms missing setsid.

**[MEDIUM] Recycled-PID kill window on SIGKILL fallback**
- `core/services/service-process.ts:198-211`
- On a loaded host the 2s race can fire as the process exits and is reaped; SIGKILL then targets a recycled pgid (= some unrelated process).

---

## 2. Code Style & Maintainability

### Naming & API

**[HIGH] Public-mutable FSM fields on `ServiceProcess`**
- `core/services/service-process.ts:91-94`
- `status`, `pid`, `exitCode`, `startedAt` are all public. `setStatus()` is private specifically to fire listeners — but anyone can write `proc.status = 'running'` and silently desync the UI.
- Fix: private backing + getter pairs.

**[MEDIUM] Three file-naming conventions in `src/ui/`**
- `Header.component.tsx`, `Home.page.tsx`, `tabs.tsx`, `App.tsx` — pick one.

**[MEDIUM] `ServiceManager.list()` `!` betrays a brittle invariant**
- `service-manager.ts:15-17` — parallel `byName` Map + `order` array. Map already preserves insertion order; drop `order`.

### Types

**[HIGH] `Record<ServiceStatus, string>` for color/glyph maps is too loose**
- `Statuses.page.tsx:7,16`, `Consoles.page.tsx:8`, `LogView.component.tsx:12`
- `colors.ts` exports `ColorToken` but nobody uses it; typos like `colors.sucess` would compile.

**[MEDIUM] `(err as Error).message` casts**
- `service-process.ts:128, 165, 289` — `catch (err)` is `unknown`; cast can be wrong.

**[MEDIUM] `Subprocess` used without generics in `signal()`**
- `service-process.ts:244-249` — also: parameter named `signal` shadows both the method and `NodeJS.Signals`.

**[LOW] `ColorToken` exported but unused** — `colors.ts:17`.

### Structural / duplication

**[HIGH] STATUS_GLYPH/STATUS_COLOR maps duplicated**
- `Statuses.page.tsx:7-23` ≡ `Consoles.page.tsx:8-15`. Extract to `ui/styles/`.

**[HIGH] `LIVE_STATES` vs `RUNNING_STATES`** — same set, two names, different typing
- `Home.page.tsx:6`, `Statuses.page.tsx:25` — export `ACTIVE_STATUSES` from `@services`.

**[HIGH] `s` / `r` handlers duplicated verbatim in Statuses and Consoles**
- `Statuses.page.tsx:61-70`, `Consoles.page.tsx:35-44` — extract to a hook or `useServices().toggle(name)`.

**[MEDIUM] `ServiceProcess` is a god class (305 lines)**
- env + setsid + path-contain + spawn + stream piping + sanitize-glue + ring buffer + FSM + three listener sets. Listener triplet reinvents EventEmitter.

**[MEDIUM] `serviceManager` is a module-import-time singleton**
- `service-manager.ts:53` — two sources of truth alongside `ServicesProvider`. Tests can't isolate it.

**[MEDIUM] `export *` barrels hide internals**
- `core/services/index.ts` re-exports `RingBuffer`, `sanitizeLogText`, etc. that nobody outside the folder uses.

**[MEDIUM] `Consoles.page.tsx:56` chrome-rows magic number**
- `5 + 1 + 1 + 1 + 1 + 1 + 1 + 2` couples to `AppShell`'s exact layout; any header/separator change desyncs. Use `flexGrow={1}` + `measureElement`.

### React/Ink

**[HIGH] `LogView` reads `serviceManager` singleton directly**
- `LogView.component.tsx:4,24` — bypasses `useServices()`. Defeats the point of the context layer.

**[HIGH] `useState`-as-force-render in `Statuses`**
- `Statuses.page.tsx:42, 46-50` — manual `force((n) => n+1)`. Replace with `useReducer` or a `useNow(1000)` hook.

**[MEDIUM] `useMemo([proc, tick])` cache-busting in `LogView`**
- `LogView.component.tsx:60` — the buffer is mutable singleton state; `tick` is a hack. Move to `useSyncExternalStore`, which also kills the flush-timer scaffolding.

**[MEDIUM] Effect both reads and writes `offset`**
- `LogView.component.tsx:65-68` — classic "derived state, not effect."

**[MEDIUM] `ServicesProvider` `useMemo` recreates action callbacks on every state change**
- `services.tsx:70-81` — split: memoize actions with `[]`, then spread per render.

### Tooling

**[HIGH] No lint, no format scripts**
- `package.json:8-12` — `.editorconfig` declares `quote_type = single`, `max_line_length = 80`, but several files violate both. `Header.component.tsx` uses double quotes; nobody catches it.

**[MEDIUM] `tsconfig.json:41-43`** — `noUnusedLocals`/`noUnusedParameters` off, while the file otherwise opts into strictness.

**[MEDIUM] `--ignoreDeprecations 5.0` in `package.json:11` and `"6.0"` in `tsconfig.json:17`** — two different versions silently muted.

### Dead code & inconsistency

- **[MEDIUM]** Commented-out `Client` block — `services.config.ts:31-37`.
- **[LOW]** Mixed `void p()` / `void p().finally(...)` / `void p().then(...)` for the same fire-and-forget situation.
- **[LOW]** Mixed inline `type` vs separate `import type` lines.

---

## 3. UI / UX Patterns

### Keybindings

**[HIGH] `q` quits unconditionally and globally**
- `Footer.component.tsx:16-20` — Footer's `useInput` is not gated by `isActive`; any future text input loses `q`. Today it's already a single-keystroke footgun.
- Fix: require Ctrl+Q for instant quit, leave plain `q` as a first-tap confirmation.

**[HIGH] Escape-twice 2s window expires silently**
- `Footer.component.tsx:22-34` — no countdown, no visual.

**[HIGH] `r` / `s` collide across pages with different scopes**
- `Home.page.tsx:24`, `Statuses.page.tsx:61,67`, `Consoles.page.tsx:35,38`
- Same key, three blast radii. Home's `r` restarts everything.
- Fix: Shift+letter = all, lowercase = selected, mirrored across pages.

**[HIGH] `a` (start-all) on Home has no confirmation, restarts services the user explicitly stopped**
- `Home.page.tsx:18`.

**[MEDIUM] `Tabs.useInput` not gated by `isActive`**
- `Tabs.component.tsx:10-14` — Tab key is consumed everywhere; any future input field can't use it.

**[MEDIUM] Case inconsistency: `G` vs `c` in LogView**
- `LogView.component.tsx:90,93` — hint row doesn't clarify case mattering; `g` is a vi-natural binding currently dead.

**[MEDIUM] No `?` help overlay anywhere.**

### Discoverability

**[HIGH] Home doesn't mention Tab/Shift+Tab or `q`/Escape**
- `Home.page.tsx:38-65` — first thing the user sees.

**[HIGH] LogView keys jammed into one run-on hint line**
- `Consoles.page.tsx:91-95` — 8 bindings, will truncate on narrow terminals; mixes page-scope and log-scope keys without separation.

**[MEDIUM] Active tab signaled by color/bold only — no glyph**
- `Tabs.component.tsx:18-32`.

**[MEDIUM] Statuses' selected service does NOT persist into Consoles**
- `Statuses.page.tsx:60`, `Consoles.page.tsx:21` — Enter "opens console" but always opens index 0. Hint literally says "open console" — broken affordance. Lift the index into shared state.

### Feedback & state

**[HIGH] Home action message disappears after 1.5s with no history**
- `Home.page.tsx:32-36` — if spawn fails immediately, the message is already gone. No diagnosis path from Home.

**[HIGH] Home doesn't reflect in-flight `stopAll` — only the Footer's quit path does**
- `Home.page.tsx:21-23`, `Footer.component.tsx:38-49` — derive `stopping` from `services.some(s.status==='stopping')` and surface globally.

**[MEDIUM] `idle` and `exited` are visually identical**
- `Statuses.page.tsx:7-14` — same `○` glyph, same `textDim` color, detail column blank (because exit code is only shown for `crashed`). Compounds the "operator stop → crashed" bug above.

**[MEDIUM] `starting` row shows no progress feedback** — no spinner, no elapsed.

**[MEDIUM] 1s uptime ticker re-renders the entire Statuses list**
- `Statuses.page.tsx:42-50` — push it into `ServiceRow` and gate per-row.

**[LOW] LogView `c` is a single-keystroke wipe with no confirmation/toast.**

### Layout & rendering

**[HIGH] `chromeRows` magic sum**
- `Consoles.page.tsx:54-57` — see structural smell above.

**[HIGH] Consoles separator is `'─'.repeat(60)` hard-coded**
- `Consoles.page.tsx:82` — App uses `columns - 2`; Consoles hard-coded 60. Wraps on narrow terminals and breaks `chromeRows`.

**[HIGH] Tab bars have no overflow handling**
- `Tabs.component.tsx:16-33`, `Consoles.page.tsx:62-80` — many services / long names wrap to a second row and break layout.

**[MEDIUM] Header LOGO is fixed 33 cols and wraps on narrow terminals.**

### Color / accessibility

**[MEDIUM] `colors.danger: '#ff0000'`** — harsh; fails contrast against `bgInverse`.

**[MEDIUM] Status conveyed by color alone in low-color terminals.**

**[LOW] `textDim #8a8a8a` on `#1b1e21`** — passes WCAG AA, fails AAA; used for the only hint row.

**[LOW] `primary` and `accent` are near-identical teals** — selected-row indicator vs active-tab background read as one.

### Empty / error / edge

**[MEDIUM] Pages still handle keystrokes when `services.length === 0`**
- `Home.page.tsx:16-30`, `Statuses.page.tsx:56-73` — Consoles guards but the others don't.

**[MEDIUM] No duplicate-name handling**
- `services.tsx:33-43` — `key={svc.name}` will collide; React reconciler breaks selection state.

**[MEDIUM] "All crashed" has no distinct state on Home**
- `Home.page.tsx:13-14` — crashes get counted as "stopped"; operator misses incidents.

### Cross-page inconsistencies

**[MEDIUM] Service-focus idioms differ** — Statuses uses arrows; Consoles uses `[`/`]` + `1-9`.

**[MEDIUM] Home uses 2-state vocabulary; Statuses uses 6-state.**

### Branding

**[LOW] Header literal "tynka chat cli"** — `Header.component.tsx:18`. Product is "myaw". Stale copy.

---

## Highest-leverage fixes (cross-cutting)

1. **Sanitizer hardening**: cap `carry`, fix the `ESC ESC` parse, tighten the CSI loop. — security
2. **FSM correctness**: distinct `stopped` state, `requestedStop` flag, exit handler guards `this.proc === subproc`, internal `exited` promise replaces side-channel ordering. — bugs
3. **Status presentation module**: one `STATUS_COLOR`/`STATUS_GLYPH`/`ACTIVE_STATUSES` source consumed by Home/Statuses/Consoles. — style + UI (fixes idle≡exited)
4. **Selected-service shared state** so Statuses' Enter actually opens the right console; also unifies focus model. — UI
5. **`useSyncExternalStore`** in `LogView`/`ServicesProvider` to delete the `tick`/`force` patterns. — style
6. **Shared `shutdown()`** between Footer's `q`/Escape and `index.tsx`'s signal handlers. — bugs + UI
7. **Add a linter + enable `noUnusedLocals`/`noUnusedParameters`** — locks down the trailing nits (quotes, dead exports, line length) once.
8. **Header brand fix** + Home help line covering Tab/`?`/`q`. — UI
