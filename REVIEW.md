# Independent Review — `feat/cycle2-system-services`

Scope: full diff of `feat/cycle2-system-services` vs `master` (1 commit, ~1900 LOC).
Build state verified locally:

- `bun run typecheck` — clean.
- `bun test` — 49 pass / 0 fail (5 files).

Verdict: the privilege model is fundamentally sound and the password genuinely
never reaches argv/env/logs in the normal path. There are, however, several
real correctness bugs (a guaranteed race in `startAndWait`, two interacting
cursor-sync effects in Statuses that can fight, a stale-snapshot bug in the
magic button, and a setState-after-unmount in `SudoProvider`), one security
*smell* in error surfacing, and a handful of robustness gaps. Details below,
severity-tagged with concrete fixes.

---

## Critical

### C1. `startAndWait` resolves `false` immediately for every required unit on the magic path (guaranteed race)
**File:** `src/core/services/system-service.ts:272-291`, interacting with `run()` at `:151-185` and `SudoProvider.ensureSudo` at `src/ui/ui-states/sudo.tsx:46-63`.

`startAndWait` does:

```ts
const initial = svc.state;
if (initial === 'active') return true;
await this.run(name, 'start');          // (A)
const deadline = Date.now() + timeoutMs;
for (;;) {
  const st = svc.state;
  if (st === 'active') return true;
  if (st === 'failed' || st === 'not-found') return false;
  ...
  await new Promise((r) => setTimeout(r, 500));
  await svc.refresh();
}
```

`run()` (line 151) early-returns `if (this.actionInFlight) return;` and is
*not* async-blocking on the actual systemd activation — it issues
`systemctl start`, then `await this.refresh()` once. `systemctl start <unit>`
returns as soon as the job is *enqueued/started*, not when the unit is
`active`. So immediately after `await this.run(...)`, `svc.state` is very
commonly still `activating` — fine, the loop handles that.

The real bug: on the **first** privileged call the cached password may be
absent. `run()` calls `sudoSession.runPrivileged()` which throws
`SudoAuthError` ("no sudo password cached"). `run()` catches it, sets
`actionInFlight = false`, `await this.refresh()`, then **rethrows**. That throw
propagates out of `startAndWait`'s `await this.run(name, 'start')` —
`startAndWait` has **no try/catch**, so the `SudoAuthError` propagates to
`startWithReprompt` (`just-start.tsx:151`), which does `catch (err) { if (err
instanceof SudoAuthError) continue; }`. That part actually works.

The genuine Critical race is different: in the `JustStartProvider` sequence the
loop checks `if (units.some((u) => u.state !== 'active'))` and per-unit `if
(u.state === 'active') continue;` using **`sysRef.current` — a snapshot taken
once at the top of `start()`** (`just-start.tsx:70`). `u` is a
`SystemServiceSummary` value object, not the live `SystemService`. Its `.state`
is frozen at the moment `start()` ran. After `startWithReprompt` brings MongoDB
up, the loop moves to Redis; the `u.state` it reads for Redis is still the
*stale* pre-sequence value, and—more importantly—the `units.some(... !==
'active')` gate and each `u.state === 'active'` skip never observe the units
that the poll has since marked active. Net effects:

1. Units already `active` at sequence start but whose snapshot predates the
   first poll (state `unknown`) are needlessly `start`ed again (mostly benign).
2. `startAndWait` *does* read the live `svc.state` (good), so the abort
   decision itself is correct — but the per-unit `if (u.state === 'active')
   continue;` short-circuits against stale data and can **skip a required unit
   that the stale snapshot shows as `active` but which has since failed**, or
   redundantly restart one. The abort-on-required-failure contract is only
   honored because `startAndWait` re-reads live state; the surrounding loop
   logic is reading a frozen snapshot and is effectively dead/again-misleading.

**Why it matters:** the locked decision is "abort the sequence if a required
unit fails." The orchestration's own gating is computed from a stale snapshot;
correctness currently rides entirely on `startAndWait`'s internal live read. A
required unit that flips to `failed` *after* the snapshot but whose snapshot
said `active` will be `continue`-skipped and never validated → app services
start anyway, violating the contract.

**Fix:** don't iterate snapshot value objects. Have `JustStartProvider` ask the
manager for the authoritative list at decision time, or expose a
`systemServiceManager.requiredUnits()` / `state(name)` and consult live state
inside the loop. At minimum, drop the `if (u.state === 'active') continue;`
fast-path and let `startAndWait` (which reads live state and already returns
`true` immediately when active) be the single source of truth.

### C2. `startAndWait` busy-polls `svc.refresh()` concurrently with the 3 s manager poll and with `run()`'s own refresh — overlapping `systemctl show` + state thrash
**File:** `src/core/services/system-service.ts:283-290` vs `acquirePolling` `:294-309` and `run()` `:184`.

While `startAndWait` loops it calls `await svc.refresh()` every 500 ms. At the
same time `acquirePolling`'s `setInterval` fires `refreshAll()` every 3 s
(Statuses or any provider is mounted), and `run()` does its own
`await this.refresh()`. Multiple `Bun.spawn('systemctl show')` for the same
unit overlap; `setState` fan-out can flip `activating → active → activating`
between an in-flight slow `show` and a fast one if results arrive out of order
(no sequence/generation guard on `refresh`). Combined with C1's stale snapshot
this produces visible glyph jitter and, worse, a late-arriving stale `show`
result can momentarily report `inactive`/`activating` for a unit that is
actually `active`, which `startAndWait` could read at exactly the wrong tick.

**Why it matters:** non-deterministic abort decisions and UI flicker; the
"required unit reached active" check can bounce.

**Fix:** add a monotonically increasing `refreshSeq` and ignore a `parseShow`
result whose seq is stale; or serialize `refresh()` per unit (a single
in-flight promise reused by concurrent callers). Pause the manager poll for a
unit while an action/`startAndWait` is in flight, or have `startAndWait`
subscribe to `onState` instead of busy-polling.

---

## High

### H1. `setPending(false)` runs after `SudoProvider` cannot unmount, but `settle`/`setPending` can fire after Statuses/Home remounts — and there is no unmount guard in `SudoProvider`
**File:** `src/ui/ui-states/sudo.tsx:39-63`.

`SudoProvider` itself lives above `AppShell` and effectively never unmounts, so
`setPending` after unmount is not the failure here — but the *resolver* stored
in `resolverRef` outlives the page that created it (Statuses/Home are swapped
out while the modal is open, by design). That part is intentional and works.

The concrete bug is the **coalescing path** at lines 50-58:

```ts
if (resolverRef.current) {
  return new Promise<boolean>((resolve) => {
    const prev = resolverRef.current!;
    resolverRef.current = (ok) => { prev(ok); resolve(ok); };
  });
}
```

If three callers race (magic button starting mongod + redis, plus a manual
Statuses `s`), each wraps the previous resolver. `submit()`/`cancel()` →
`settle(ok)` calls `resolverRef.current` **once**, which chains through all
wrapped resolvers — good. But `settle` also does
`resolverRef.current = null; setPending(false);` *before* invoking the chain
(`sudo.tsx:40-43`). The chained `resolve(ok)` calls run synchronously inside
`settle` while `pending` is being set false — fine for React, but any caller
that calls `ensureSudo()` again *between* `resolverRef.current = null` and the
React commit will see `resolverRef.current === null` and `pending` still
visually true, opening a **second** modal request that races the first’s
teardown. Narrow, but reachable when the magic sequence and a manual keypress
interleave within one tick.

**Why it matters:** can leave `pending` true with no modal, or double-prompt.

**Fix:** capture and clear the chain *after* reading it, and gate re-entry on
`pending` as well as `resolverRef.current`. Simpler: serialize with a single
`Promise` field (`inFlight: Promise<boolean> | null`) and return it to all
concurrent callers rather than hand-rolling resolver wrapping.

### H2. The two cursor-sync effects in `Statuses` can fight / cause extra renders
**File:** `src/ui/pages/Statuses.page.tsx:92-100`.

```ts
useEffect(() => {
  if (inAppRange) setSelectedIndex(clampedCursor);
}, [inAppRange, clampedCursor, setSelectedIndex]);

useEffect(() => {
  if (inAppRange && selectedIndex !== clampedCursor) setCursor(selectedIndex);
}, [selectedIndex, inAppRange, clampedCursor]);
```

Effect A pushes `cursor → selectedIndex`. Effect B pushes
`selectedIndex → cursor`. They don't form a hard infinite loop *only* because
`SelectedServiceProvider` clamps `selectedIndex` and `setRawIndex` is
identity-stable, so once they agree both effects' guards are false. But the
transient is fragile: when the app-service list length changes (a service
crashes/exits and `services.length` shrinks) while a system row is selected,
`clampedCursor` recomputes, `inAppRange` can flip true, Effect A writes
`selectedIndex = clampedCursor`, Effect B sees the old `selectedIndex` and
writes `setCursor(selectedIndex)` — a one-frame cursor jump back to an app row
the user didn't select. With the 3 s system poll re-rendering this component
constantly, the jump is observable.

**Why it matters:** selection visibly jumps when services churn while the user
is on a system row; arrow nav feels unreliable.

**Fix:** make the cursor the single source of truth and *derive*
`selectedIndex` (push only one direction: cursor→selected when in app range),
or reconcile both in a single effect that computes the desired pair and writes
only the one that's wrong. Don't keep two opposing one-way syncs.

### H3. `sudo -k` defeats in-app caching intent on every call and can re-trigger PAM lockout / multi-attempt counting
**File:** `src/core/services/sudo-session.ts:119-138`.

`-k` is passed on *every* `runPrivileged`. Comment says this makes sudo "always
consume our password (deterministic)". True, but it also means: each privileged
action is a fresh PAM authentication. If the cached password is wrong (user
typo cached via `setPassword`), the magic-button sequence fires
`startWithReprompt` for each unit; each `startAndWait`→`run`→`runPrivileged`
performs a full failed sudo auth before `AUTH_FAILURE_RE` clears the cache and
the loop re-prompts. On PAM stacks with `pam_faillock`/`pam_tally2`, several
back-to-back failed `sudo` auths (one per unit, ×3 attempts in
`startWithReprompt`, ×N units) can **lock the user's account**. There is no
"validate once before fanning out."

**Why it matters:** a single mistyped password during "just start all" can
produce up to ~`3 × units` real failed sudo authentications and trip account
lockout — a bad failure mode for a dev convenience tool.

**Fix:** validate the password once (`sudo -S -k -v` or a single
`systemctl show`-less probe) before the per-unit fan-out; only proceed when it
succeeds. Or run the required units sequentially and stop the whole
`startWithReprompt` retry budget at the *session* level, not per unit.

### H4. Auth-failure detection is a locale-sensitive English regex on stderr
**File:** `src/core/services/sudo-session.ts:82-83,146-150`.

```ts
const AUTH_FAILURE_RE =
  /incorrect password|sorry, try again|password is required|authentication failure/i;
...
if (code !== 0 && AUTH_FAILURE_RE.test(stderr)) { this.clear(); throw new SudoAuthError(); }
```

`sudoEnv()` forwards `LANG`/`LC_ALL`/`LC_CTYPE` (`:75`). On a non-English
locale, sudo emits a localized failure message (`Mot de passe incorrect`,
`Simsiz parol`, etc.). The regex misses it → `code !== 0` but no
`SudoAuthError` → the wrong password is **never cleared**, `runPrivileged`
returns `{ code: 1, ... }`, `run()` treats it as a systemctl failure
(`systemctl exited 1`), the UI never re-prompts, and the now-poisoned password
stays cached for the whole session. Every subsequent privileged action fails
silently with no path to recovery short of restart.

**Why it matters:** complete loss of the system-service feature for non-English
users, with a confusing "systemctl exited 1" instead of a re-prompt. Also a
mild robustness/security issue: a stale bad credential lingers.

**Fix:** don't parse human text. Force a stable locale for the sudo child
(`LC_ALL=C` / `LANGUAGE=C`) instead of forwarding the user's, **or** detect
auth failure structurally: run `sudo -S -k -n false`-style probe, or rely on
the documented exit semantics (sudo exits 1 specifically on auth failure with
`-S` and an empty prompt) plus a stdin-was-consumed heuristic. At minimum,
clear the password on *any* non-zero exit that occurred before systemctl could
have run (distinguish "sudo rejected" from "systemctl failed" by checking
whether stdout/stderr looks like systemctl output vs sudo's).

---

## Medium

### M1. `pgrep -af -- code` "already open" check is both false-positive and false-negative prone
**File:** `src/core/services/launch-vscode.ts:23-43`.

`pgrep -af -- code` matches **any** process whose full command line contains
`code` (e.g. `vscodium`, `code-server`, `node .../codecov`, an editor opened on
an unrelated repo, a shell running `git log --oneline | grep code`). Then
`out.includes(vsCodeWorkspacePath)` requires the workspace path to literally
appear in some matched line. Most real VS Code instances are
`/usr/share/code/code --type=...` renderer/util processes that **do not** carry
the workspace path on argv, so the common case is a false negative (relaunch
anyway — acceptable per Roadmap) but the broad `code` match can also false-
positive against an unrelated process whose argv happens to contain both
`code` and the workspace path string.

**Why it matters:** Roadmap explicitly accepts false negatives; the
false-positive (silently skipping a wanted launch) is the worse direction and
isn't acknowledged.

**Fix:** anchor the match to the launcher binary
(`pgrep -af -- '(^|/)code( |$)'` won't work with `pgrep -f` regex nuances —
better: `pgrep -af -- "$CODE_BIN"` using the resolved absolute `code` path) and
require the workspace path token, or just drop the check (`code <ws>` is
idempotent and focuses the existing window — the comment already says so).

### M2. `run()` clears `actionInFlight` *before* `refresh()` on the auth-error path, opening a re-entrancy window
**File:** `src/core/services/system-service.ts:173-185`.

```ts
} catch (err) {
  if (err instanceof SudoAuthError) {
    this.emit('authentication failed');
    this.actionInFlight = false;     // (1) cleared early
    await this.refresh();            // (2) async gap with guard down
    throw err;
  }
  this.emit(`action failed: ${errMsg(err)}`);
} finally {
  this.actionInFlight = false;       // (3) also here
}
await this.refresh();                // (4) runs again on non-auth path
```

On the `SudoAuthError` branch the guard is dropped at (1), then there's an
`await this.refresh()` (2) during which a second `run()` (e.g. user mashes `s`,
or the magic loop’s next attempt) passes the `if (this.actionInFlight) return;`
check and starts a concurrent privileged action / state transition. Also, on
the non-auth catch path, `await this.refresh()` runs **twice** ((before `throw`
is skipped) the `finally` clears the flag then line 184 refreshes, and the
catch already implicitly falls through) — minor wasted spawn, but the
re-entrancy window is the real issue.

**Why it matters:** double-fires privileged commands / overlapping state
machine transitions for one unit; interacts with C2.

**Fix:** keep `actionInFlight = true` until *all* work (including the final
`refresh`) is done; clear it exactly once in `finally` and do the refresh
before clearing, or guard refresh re-entrancy separately.

### M3. `Statuses` `say()` writes to `message` state that resets to stale value across remounts; no auto-expiry
**File:** `src/ui/pages/Statuses.page.tsx:102-112,229`.

`message` (e.g. "opened Claude in kitty …", "system action failed: …") never
clears. After the password modal swaps Statuses out and back in, `message`
resets to `null` (fresh mount) — so a "couldn't open terminal" message shown
right before a privileged prompt is lost; conversely a stale success message
persists indefinitely until overwritten. The `mounted` ref guard (`:103-112`)
correctly prevents setState-after-unmount for the async `privileged()` path,
which is good — but the UX of a permanently sticky status line is inconsistent
with the rest of the app (Footer/Home use timed confirms).

**Why it matters:** minor UX inconsistency; lost error feedback across the
modal swap (the most likely time an error occurs).

**Fix:** give `message` a timeout (like `Home`'s `pending`), and/or hoist
transient launcher feedback into a provider that survives the remount, mirror
of `JustStartProvider`’s rationale.

### M4. `containedPath` realpath fallback can still admit a symlink escape when only the *child* is missing
**File:** `src/core/services/contained-path.ts:23-38`.

`realpathSync(target)` throwing ENOENT (service not cloned yet — expected)
makes the function fall back to the **lexical** `target`. But if `root` itself
contains a symlinked ancestor and `target` partially exists through a symlink
that resolves outside root, `realpathSync(target)` can succeed while
`realpathSync(rootAbs)` resolves elsewhere, or vice versa — the catch only
re-throws when the message includes "escapes workspace", so a genuine ENOENT on
`target` swallows the symlink check entirely and returns the lexical path. For
the *launch-terminal* use this is then handed to a shell `cd`. The original
code in `service-process.ts` had identical behavior, so this is **not a
regression** (extraction is faithful — verified against the removed block in
the diff), but the new caller (`launchClaudeTerminal`) widens the blast radius:
a lexically-valid path that is actually a dangling symlink to outside root will
be `cd`'d into once it resolves.

**Why it matters:** defense-in-depth gap newly reachable from the terminal
launcher; low likelihood (requires attacker-controlled symlink inside the
workspace root) but worth noting since this cycle promoted the helper to a
security boundary for a new sink.

**Fix:** in `launchClaudeTerminal`, after `existsSync(dir)` (line 137) re-run
`realpathSync` and re-assert containment on the now-existing path before
spawning, since by then the target must exist.

### M5. `redis-server` vs `redis` unit mismatch silently degrades to `not-found` with no actionable UX
**File:** `src/core/data/system-services.config.ts:36-42`, surfaced at `Statuses.page.tsx:346`.

The config hardcodes `unit: 'redis-server'` (Debian/Ubuntu). On RHEL/Arch/macOS
the unit is `redis`; `systemctl show redis-server` →
`LoadState=not-found` → row renders `not found` with a warning glyph. The
magic button: `required: true` for Redis, so a `not-found` Redis means
`startAndWait` returns `false` (`st === 'not-found'`) → **the entire "just
start all" sequence aborts** on a perfectly healthy machine that simply names
the unit `redis`. The only hint is a code comment in the config file.

**Why it matters:** "just start all" is the headline feature; it hard-aborts
out of the box on any non-Debian distro. Roadmap’s "graceful degradation"
decision is about *systemctl absent*, not *unit misnamed* — this case isn't
covered.

**Fix:** allow `unit` to be an ordered candidate list (`['redis-server',
'redis']`) and pick the first whose `LoadState !== not-found`; or detect
`not-found` on a `required` unit and surface a specific "unit not found —
adjust system-services.config.ts" message instead of a generic abort.

---

## Low

### L1. `runPrivileged` reads `proc.stdout`/`proc.stderr` via `new Response(...).text()` with no size bound
**File:** `src/core/services/sudo-session.ts:140-144`; same pattern in
`system-service.ts:130-133` and `launch-vscode.ts:35-38`.

`systemctl` output is tiny, so this is fine in practice, but there's no
`maxBuffer`. A misbehaving/compromised `systemctl` (PATH is hardened, so
low risk) or a verbose unit could stream unbounded into memory. Consistency
nit: the rest of the codebase uses `RingBuffer`-bounded log capture.

**Fix:** cap the read (read first N KB; the parser only needs a few lines).

### L2. `sudoEnv()` forwards `TERM`; `sudo -S` with a TTY-aware PAM module can still try to prompt on the terminal
**File:** `src/core/services/sudo-session.ts:71-80`.

`-S` reads the password from stdin, but some PAM configs (`pam_systemd`,
smartcard, U2F) bypass stdin entirely and write to `/dev/tty`. Since the child
inherits no controlling TTY here (Bun.spawn without a pty) this likely fails
closed, but forwarding `TERM` is unnecessary for a non-interactive sudo and
slightly increases the chance a PAM module decides it's interactive. Minor
hardening: drop `TERM` from `sudoEnv` (it's only meaningful for interactive
programs).

### L3. `parseShow` treats `reloading` as `active` but ignores `maintenance`
**File:** `src/core/services/system-service.ts:55-69`.

`ActiveState` can also be `maintenance` (systemd ≥ newer) → falls through to
`unknown`. Cosmetic, but a unit in maintenance will show `unknown` rather than
something clearer. Low priority; note for completeness.

### L4. `buildArgv` family detection is by basename and misses common aliases
**File:** `src/core/services/launch-terminal.ts:106-124`.

- `gnome-terminal` symlinked/wrapped as `gnome-terminal.real` (some distros) →
  falls to the `-e` default, which **gnome-terminal does not support**
  (`-e` is deprecated/removed in newer GNOME Terminal; it wants `--`). Launch
  silently fails (stdio ignored, detached). The `.wrapper` strip handles the
  Debian alias but not `.real`.
- `wezterm-gui` (the actual GUI binary on some installs) → default `-e`,
  wrong; wezterm needs `start --`.
- `kgx` (GNOME Console, the modern gnome-terminal replacement) → default `-e`;
  kgx wants `-e <cmd...>` actually works, so fine, but it's untested.

**Why it matters:** "open Claude here" silently no-ops on these setups (stdio
is `ignore` + detached, so the user sees nothing). The test matrix
(`launch-terminal.test.ts`) only covers exact canonical names.

**Fix:** match by prefix/family (`startsWith('gnome-terminal')`,
`startsWith('wezterm')`), and since failures are invisible, consider a quick
post-spawn liveness check or at least surface "spawned <emulator>" so a silent
failure is distinguishable from success in the status line (currently it
reports `ok` the instant `Bun.spawn` doesn't throw, even if the emulator exits
immediately).

### L5. `JustStartProvider` `start()` deps omit `openVsCode` import-time constant — fine, but `systemAvailable` is read inside while excluded sometimes
**File:** `src/ui/ui-states/just-start.tsx:128`.

`useCallback` deps are `[startAll, startAndWait, ensureSudo, systemAvailable]`.
`openVsCode` is a module constant so excluding it is correct. `sysRef.current`
is intentionally read via ref (documented). This is acceptable but see C1: the
ref snapshot pattern is the actual problem, not the deps. Flagging only so the
reviewer doesn't "fix" the deps array and miss C1.

### L6. `Footer`/`AppShell` gate on `!sudoPending`, but `Help` overlay + modal can both want Escape
**File:** `src/App.tsx:51-60`, `src/ui/components/Footer.component.tsx:21-43`.

When `sudoPending` is true, `PasswordPrompt` renders and its `useInput` has no
`isActive` gate (`PasswordPrompt.component.tsx:16`) — it's always active while
mounted, which is correct since it's only mounted when pending. But if
`helpOpen` was true when a privileged action triggers the prompt, `AppShell`
renders `PasswordPrompt` (pending wins over helpOpen at `App.tsx:78-84`) yet
`helpOpen` stays `true` in state; on cancel/submit the user is dumped back into
the Help overlay rather than the page they acted from. Minor surprise.

**Fix:** `setHelpOpen(false)` when `sudoPending` transitions true (effect), or
have `ensureSudo` close help.

---

## Nits

- `system-service.ts:281` comment ("Compare a throwaway copy, not `svc.state`
  directly: type-guarding…") documents a TS-narrowing workaround with
  `const initial = svc.state;` — but `initial` is then only used for the
  `=== 'active'` check; the loop reads `svc.state` fresh anyway. The comment
  over-explains a non-issue and the `initial` local is arguably dead clarity.
  Harmless, but the rationale is misleading (the real reason to re-read is
  liveness, not TS narrowing).
- `sudo-session.ts:42` `SYSTEMCTL_PATH` is exported from the security module
  and re-exported via the `@services` barrel and consumed by
  `system-service.ts` for the *unprivileged* `systemctl show`. Two different
  trust contexts (privileged sudo vs unprivileged read) share one path
  constant. Correct today, but a future edit to one use could surprise the
  other. Consider a comment or a separate `SYSTEMCTL_RO_PATH` alias.
- `Statuses.page.tsx:55` `URL_COLUMN_OFFSET = 59 + 2;` magic number duplicated
  from column widths (2+3+18+10+14+12). Fragile if any `<Box width>` changes;
  derive it.
- `launch-terminal.ts:158` `cd ${shq(dir)} && claude; exec bash` — if `claude`
  is not on PATH in the spawned login shell, the window flashes an error then
  drops to `exec bash` (acceptable), but there's no feedback path; consider
  `command -v claude || echo "claude not found"`. Cosmetic.
- `system-services.config.ts:67` `openVsCode = false` and
  `terminalCommand = null` as bare `let`/`const` exports mean changing them
  requires editing source (consistent with `services.config.ts`, so acceptable
  by the established convention — noting only that the Roadmap implies
  "config-gated").
- `shutdown.ts:22` `process.exit(code)` inside `finally` after
  `await serviceManager.stopAll()` — if `stopAll()` rejects, the `finally`
  still clears the password and exits (good), but the rejection is swallowed
  silently with no log. Low impact on shutdown, but a crash during stop is
  invisible.

---

## Test gaps (P2.3 deliverable)

The three new test files are well-targeted but under-assert the
security-critical and race-prone properties:

1. **`sudo-session.test.ts`** — Good: asserts password not in argv, fed on
   stdin newline-terminated, `-S`/`-k`/`--` present, auth-failure clears cache.
   **Gaps:**
   - No assertion that the password is **never in `env`** (the env object is
     not captured/inspected — only `cmd`/`stdin`). P2.1 explicitly requires
     "never in env"; the test doesn't prove it. Add `expect(JSON.stringify(env
     ?? {})).not.toContain('hunter2')`.
   - No test for the **non-English auth-failure** miss (H4) — would have caught
     the locale bug. Add a case with a localized stderr and assert current
     behavior (documents the gap) or the fixed behavior.
   - No test that `clear()` actually zeroes after a *successful* run +
     shutdown.
   - `fakeSpawn` returns `stdout`/`stderr` as plain strings; real `Bun.spawn`
     returns `ReadableStream`. `new Response(string)` happens to work, so the
     test passes, but it isn't exercising the streaming read path the real
     code uses. Slightly weakens the "reads via `new Response`" claim.

2. **`launch-terminal.test.ts`** — Good `shq` injection case and per-family
   argv. **Gaps:**
   - No `wezterm-gui` / `gnome-terminal.real` / `kgx` cases (L4 bugs uncaught).
   - Doesn't test `resolveEmulator` priority order (config → `$TERMINAL` →
     probe) or absolute-path-exists short-circuit at all — the
     `terminalCommand`/`$TERMINAL` precedence and the `c.startsWith('/')`
     branch are untested.
   - No test that `containedPath` rejection produces `path-missing` (the
     security-relevant failure mode for this sink).

3. **`system-service.test.ts`** — Only `parseShow`. **Gaps (significant):**
   - **No test of `assertAllowed` / unit-name allowlist rejection** — P2.3
     explicitly lists "unit-name allowlist rejection" as a required test and
     P2.1 calls it the injection guard. It is completely untested.
   - **No test of magic-button abort logic when a required unit fails** —
     also explicitly required by P2.3. The `startAndWait`/abort path (C1) has
     zero coverage; a test here would likely have surfaced C1.
   - No test of `acquirePolling` ref-counting (subscribe/unsubscribe
     start/stop the timer) or the `actionInFlight` re-entrancy guard (M2).

Net: the suite proves the *static* "password not in argv / on stdin" property
well, but does **not** cover two properties the Roadmap (P2.1/P2.3) names as
release-gating — allowlist rejection and magic-button-abort — nor the
locale/auth-failure correctness (H4) or any race.

---

## What's solid

- **Privilege choke point design.** Hardcoding `sudo … systemctl` with only
  the systemctl args caller-chosen, absolute-path resolution for
  `sudo`/`systemctl` mirroring `SETSID_PATH`, a conservative `sudoEnv()`, and
  password-on-stdin are all correct and well-commented. In the normal flow the
  password genuinely never touches argv, env, the ring buffer, or `emit()`. I
  could not find a leak path on the happy path.
- **`shq()` POSIX single-quote escaping is correct** (`'\''` technique) and the
  one shell string is the only one, fed a `containedPath()`-validated dir —
  exactly as the Roadmap locks it. The injection test is a real test.
- **`sudoSession.clear()` is wired into both `shutdown()` and the auth-failure
  path**, and shutdown deliberately does **not** stop system services — matches
  the locked decisions.
- **Input gating while the modal is open** (`AppShell` and `Footer` both stand
  down on `sudoPending`; `PasswordPrompt` ignores ctrl/meta chords and never
  echoes) is the right shape and prevents the obvious password-leak-into-quit.
- **`JustStartProvider` lives above `AppShell`** so the orchestration survives
  the page swap — the architectural call is correct (the bug is the *snapshot*,
  not the placement).
- **`containedPath` extraction is faithful** to the original in
  `service-process.ts` (verified line-by-line against the removed block); no
  behavioral regression in the move, and `service-process.ts` correctly
  delegates.
- **Graceful degradation for absent systemctl** (`systemctlAvailable()`,
  `available()`, the Statuses "unavailable" branch, `run()`’s guard) is
  consistently threaded.
- Typecheck clean, all 49 tests green, code style/comments consistent with the
  existing codebase conventions.

---

### Suggested priority order

1. C1 / C2 — magic-button correctness vs the locked abort contract (and the
   poll/`startAndWait` race feeding it).
2. H4 — locale-sensitive auth detection silently poisons the session for
   non-English users (also a stale-credential smell).
3. H3 — mistyped password can fan out into account lockout.
4. H1 / H2 — modal coalescing re-entry and the dueling Statuses cursor effects.
5. M5 — out-of-the-box hard abort on non-Debian (`redis` vs `redis-server`).
6. Test gaps for allowlist rejection + magic-button abort (release-gating per
   Roadmap P2.1/P2.3).
