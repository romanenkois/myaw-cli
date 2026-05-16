# myaw-cli — Task Plan

Tasks derived from [AUDIT.md](./AUDIT.md). Each task has a **scope** (files touched) and a **dispatch** field saying whether it can run in parallel with other agents or must be sequenced.

## Dispatch legend

- **Foundation** — must land **before** any task that depends on it. These introduce or rename shared symbols (types, modules, exports). Run one agent at a time within this phase.
- **Parallel-safe** — touches a single file or a disjoint subtree. Multiple agents can run simultaneously **once their foundation deps are met**.
- **Serialize-on-file** — multiple tasks all want to edit the same hot file (typically `service-process.ts`). Either bundle them into one agent, or run sequentially.

Tasks within a phase are ordered roughly by leverage (security/correctness → UX → polish).

---

## Phase 0 — Foundation (sequential, must come first)

These change shared types, public APIs, or shared modules. Later tasks reference these. Do them one at a time, in this order.

### F1. Set up linter & formatter (Biome) ✅ (commit 89826db)
- **What:** Add Biome (or Prettier + ESLint). Wire `bun run lint`, `bun run format`. Enforce `.editorconfig`'s `single quotes` and 80-col line length. Optional: pre-commit hook.
- **Scope:** new `biome.json`, `package.json` (scripts + devDep). Run `bun run format --write` once across all of `src/`.
- **Dispatch:** **Foundation**. Doing this first means every later PR auto-applies the same style; doing it later forces a noisy reformat.
- **Why first:** the trailing-style nits below (quotes, import order, fire-and-forget style) become free once the linter exists. Also "files reformat themselves on save" is a productivity unlock for every later task.

### F2. Enable strictness flags in `tsconfig.json` ✅ (commits ef9c610, f4516ae; O4 folded in)
- **What:** Flip `noUnusedLocals: true` and `noUnusedParameters: true` (with `_` opt-out). Drop the duplicate `--ignoreDeprecations 5.0` from `package.json` and keep only the `tsconfig` entry — pick one version (or remove both and fix the actual deprecation).
- **Scope:** `tsconfig.json`, `package.json`.
- **Dispatch:** **Foundation**. Surfaces dead code that later cleanup tasks will remove; running it after parallel work would create rework.

### F3. Extract status presentation module ✅ (commit 5d3c24d)
- **What:** New file `src/ui/styles/status.ts` (or `src/ui/status-presentation.ts`) exporting `STATUS_GLYPH`, `STATUS_COLOR`, `ACTIVE_STATUSES: ReadonlySet<ServiceStatus>`, and `STATUS_LABEL`. Delete the duplicated literal maps in `Statuses.page.tsx`, `Consoles.page.tsx`, and the `RUNNING_STATES`/`LIVE_STATES` constants in `Home.page.tsx`/`Statuses.page.tsx`.
- **Scope:** new file + 3 page files + barrel.
- **Dispatch:** **Foundation**. UI tasks below assume `STATUS_GLYPH` already lists distinct glyphs for `idle`/`exited`/`stopped`, and Home assumes `ACTIVE_STATUSES` already exists.

### F4. Extend `ServiceStatus` FSM (`stopped`, `exitSignal`) + fix exit-handler races ✅ (commit 0c2f0a3)
- **What:** Add `stopped` to `ServiceStatus`. Track `requestedStop: boolean` and `exitSignal?: string` in `ServiceProcess`. The exit handler picks `stopped` when `requestedStop`, `exited` on code 0, `crashed` otherwise. Guard with `if (this.proc === subproc)` before nulling state. Resolve an internal `private exited: Promise<void>` **after** state cleanup; `stop()`/`restart()` await that, not `proc.exited`.
- **Scope:** `core/services/service-process.ts`, then update `STATUS_GLYPH`/`STATUS_COLOR` in F3's new module, and `Statuses.page.tsx` detail-column logic to render `exit <code>` for `exited`/`stopped` and `signal <SIG>` for crashes.
- **Dispatch:** **Foundation**. Several UI fixes (idle≡exited glyph, "stopAll crashed" misreporting, Home crash counter) depend on the new state.

### F5. Encapsulate `ServiceProcess` public state ✅ (bundled with F4, commit 0c2f0a3)
- **What:** Make `status`, `pid`, `exitCode`, `startedAt`, `exitSignal` private; expose as getters. Update `ServicesProvider`'s `snapshot()` and any test reads.
- **Scope:** `core/services/service-process.ts`, `ui/ui-states/services.tsx`. Touches the *same file* as F4 — bundle them or do F4 then F5.
- **Dispatch:** **Foundation** (after F4).

### F6. Add `getProcess` to `useServices()` + shared `shutdown()` + selected-service context ✅ (commit 3de6b98)
- **What:**
  1. Expose `getProcess(name) → ServiceProcess` (or a typed handle) on `useServices()`; refactor `LogView` to use it instead of importing `serviceManager` directly.
  2. Export a single `shutdown(code)` helper from `src/index.tsx` (or new `src/shutdown.ts`) that owns the `shuttingDown` flag and calls `process.exit`. `Footer` calls into it instead of running its own `stopAll().finally(exit)`.
  3. Lift the "selected service index" into a new `SelectedServiceProvider` (or extend `TabsProvider`) so Statuses' Enter opens the right console.
- **Scope:** `src/index.tsx`, `ui/ui-states/services.tsx`, `ui/ui-states/tabs.tsx` (or new file), `ui/components/Footer.component.tsx`, `ui/components/LogView.component.tsx`, `ui/pages/Statuses.page.tsx`, `ui/pages/Consoles.page.tsx`.
- **Dispatch:** **Foundation**. Spans the React boundary; many later UX tasks assume shared selected-service state and a single shutdown path.

---

## Phase 1 — Parallel-safe (after foundation)

Each task touches a disjoint file/subtree. Spawn one agent per task; they can run concurrently.

### P1.1. Sanitizer hardening ✅ (absorbed into commit 690bd44)
- **What:** (a) Cap `carry` length in `pipeStream` and force-emit a line at e.g. 64 KiB (the relevant code is in `service-process.ts`, but the cap constant + tests go here too). (b) Fix `ESC ESC <introducer>` mis-parse: when `next === ESC`, advance only one byte so the second ESC reprocesses. (c) Tighten CSI loop to only accept `0x20-0x3F` until a `0x40-0x7E` final. (d) Add unit tests for each case in `sanitize.test.ts`.
- **Scope:** `core/services/sanitize.ts`, `core/services/sanitize.test.ts`. The `carry` cap also touches `service-process.ts:pipeStream` — coordinate with P1.2.
- **Dispatch:** **Parallel-safe** (with P1.2 caveat).

### P1.2. `service-process.ts` reliability bundle ✅ (commit 690bd44)
- **What:** Bundle into one agent because they all edit the same file:
  - `subproc.exited.then(...)` → `.then(...).catch(...)`
  - `pipeStream(...)` call sites: append `.catch`; inside `pipeStream` wrap reader in `try/finally { reader.releaseLock() }`; wrap listener invocations (`logListeners`/`statusListeners`/`clearListeners`) in try/catch so one bad listener doesn't break the fanout.
  - `stop()`: track a `pendingStop` flag synchronously so calls during `starting` aren't silent no-ops.
  - SIGKILL recycled-PID guard: re-check liveness (`process.kill(pid, 0)`) before escalating, or shorten the race window.
  - Lexical → real path: `realpathSync` both root and target in `containedPath`.
  - `setsid` lookup: restrict to `/usr/bin/setsid` and `/bin/setsid`; do not honor inherited `PATH`.
  - Without setsid, use Bun's `detached: true` to still get a process group.
  - Tighten the `Subprocess<...>` generic on `signal()`; rename param `signal` → `sig`.
  - `(err as Error).message` → small `errMsg(unknown)` helper.
- **Scope:** `core/services/service-process.ts`. Bundle everything that edits this file into a single agent run.
- **Dispatch:** **Serialize-on-file**. Run alone; reads cleanly after Phase 0.

### P1.3. Service-manager cleanup ✅
- **What:** Drop the parallel `order: string[]`; use `Array.from(this.byName.values())` (Map preserves insertion order). Add a duplicate-name check at construction; throw with a clear message. Add `autoStart()` method and call it from `index.tsx` instead of the loop there.
- **Scope:** `core/services/service-manager.ts`, `src/index.tsx`.
- **Dispatch:** **Parallel-safe**.

### P1.4. Replace `tick`/`force` with `useSyncExternalStore` ✅
- **What:** In `LogView`: subscribe via `useSyncExternalStore(subscribe, () => proc.buffer.toArray())`. Delete `FLUSH_MS`, `flushTimer`, `tick`, and `useMemo([proc, tick])`. Move offset clamping into render (derived state, not effect).
- **Scope:** `ui/components/LogView.component.tsx`.
- **Dispatch:** **Parallel-safe**. Depends on F6 (LogView already routed through `useServices`).

### P1.5. Statuses page refresh & rendering ✅ (commit 79c52ea)
- **What:**
  - Replace `useState`-as-force-render with `useReducer((n)=>n+1, 0)` or a `useNow(1000)` hook.
  - Push the uptime tick into `ServiceRow` and gate per-row by `ACTIVE_STATUSES.has(svc.status)`.
  - Animate `starting` glyph (cycle `◐ ◓ ◑ ◒`) and show elapsed since `startedAt`.
  - Show `exit <code>` for `exited`/`stopped` rows (using the new state from F4).
  - Disable `s`/`r`/Enter when `services.length === 0`.
- **Scope:** `ui/pages/Statuses.page.tsx`.
- **Dispatch:** **Parallel-safe**.

### P1.6. Consoles page layout ✅ (commit e1c1d69)
- **What:**
  - Replace the magic `chromeRows = 12` sum: wrap the LogView in `<Box flexGrow={1}>` and pass `useWindowSize` minus header height, **or** use `measureElement`.
  - Replace `'─'.repeat(60)` with `columns - 2` (use `useWindowSize`).
  - Implement service-tab overflow: truncate names with ellipsis past a width budget; show `+N more` indicator.
  - Guard `r` with the same status check as `s`.
  - Split the long hint row into "page" vs "log" groups; allow soft wrap.
- **Scope:** `ui/pages/Consoles.page.tsx`.
- **Dispatch:** **Parallel-safe**.

### P1.7. Home page UX ✅ (commit 40074d5)
- **What:**
  - Pin the action message until services reflect intent (derive `running`/`stopped`/`crashed` counters and use those instead of a fading toast).
  - Show "M crashed" segment in red when `crashed` count > 0.
  - Disable `a`/`x`/`r` and show CTA when `services.length === 0`.
  - Add a help line: `Tab/Shift+Tab to switch · ? for help · q to quit`.
  - Confirm `a` and `r` ("press again within 2s") since both have full-fleet blast radius — or align them with Shift+letter convention (see P1.8).
- **Scope:** `ui/pages/Home.page.tsx`.
- **Dispatch:** **Parallel-safe**.

### P1.8. Unify keybindings across pages ✅ (commit e8ed1d2)
- **What:** Adopt the `Shift+letter = all`, `lowercase = selected` convention: `Shift+R` restart all (Home), `r` restart selected (Statuses/Consoles), same for `S`/`s`. Mirror on every page. Update hints. Pick one focus idiom (recommend: arrows + `1-9` everywhere; drop `[`/`]` or repurpose for tab switching).
- **Scope:** `ui/pages/Home.page.tsx`, `Statuses.page.tsx`, `Consoles.page.tsx`. Touches multiple files but each is independent within this task — give it to one agent.
- **Dispatch:** **Parallel-safe** (single agent across the three pages).

### P1.9. Footer & shutdown polish ✅
- **What:**
  - Route the `q`/Escape paths through F6's shared `shutdown()`.
  - Replace the two booleans (`confirmExit`, `stopping`) with `useState<'idle'|'confirming'|'stopping'>`.
  - Show a live countdown on the confirmation line (e.g. `…again within 2s` then `…1s`).
  - Make `q` require Ctrl, or treat plain `q` as a first-tap confirm like Escape; reserves bare `q` for future input fields.
- **Scope:** `ui/components/Footer.component.tsx`.
- **Dispatch:** **Parallel-safe**.

### P1.10. Tabs component fixes ✅
- **What:** Gate `useInput` by `isActive` or by a future "input-focused" context. Add a glyph (`▸` or `[ ]`) to the active tab so selection isn't color-only. Truncate / overflow tab labels if total width > terminal columns. Add `1`/`2`/`3` (or Alt+1/2/3) jumps for direct tab switching.
- **Scope:** `ui/components/Tabs.component.tsx`, `ui/ui-states/tabs.tsx`.
- **Dispatch:** **Parallel-safe**.

### P1.11. Help overlay (`?`) ✅
- **What:** New `Help.component.tsx` that renders a full-screen modal listing every active binding for the current tab. Bind `?` globally; close on Escape/`?`.
- **Scope:** new `ui/components/Help.component.tsx`, wire into `App.tsx`.
- **Dispatch:** **Parallel-safe** (new file).

### P1.12. LogView UX polish ✅
- **What:** Add `g` (top) and `G` (bottom), document case in hint. Require `Shift+C` or two-tap for `c clear`, or show a "logs cleared" toast in place of the empty viewport. When buffer is empty, show "no log output yet" instead of leading blank padding (or top-align until the buffer fills).
- **Scope:** `ui/components/LogView.component.tsx`. Coordinate with P1.4 (same file).
- **Dispatch:** **Serialize-on-file** with P1.4. Either bundle into one agent or run P1.4 first.

### P1.13. Color & accessibility pass ✅
- **What:** Soften `danger` from `#ff0000` to `#e5484d` (or similar). Bump `textDim` to ~`#a8a8a8` for WCAG AAA on the hint row. Pick an `accent` that's clearly distinct from `primary` (e.g. yellow or magenta) so selected-row indicator doesn't look like the active-tab background. Use `ColorToken` to type the status maps in F3.
- **Scope:** `ui/styles/colors.ts`; the consumers were already updated in F3.
- **Dispatch:** **Parallel-safe**.

### P1.14. Header branding fix + narrow-terminal guard ✅
- **What:** Change literal `"tynka chat cli"` → `"myaw chat cli"`. Hide the LOGO below a width threshold (`columns < 60 ? null : LOGO`) so it can't wrap and explode header height.
- **Scope:** `ui/components/Header.component.tsx`.
- **Dispatch:** **Parallel-safe**.

### P1.15. Dead code & comments ✅
- **What:** Delete the commented `Client` config block in `services.config.ts`. Remove unused `ColorToken` export (or start using it in P1.13). Document/justify the still-mutable module-level `nextLineId` counter.
- **Scope:** `core/data/services.config.ts`, `ui/styles/colors.ts`.
- **Dispatch:** **Parallel-safe**.

### P1.16. Barrel cleanup ✅
- **What:** Replace `export *` in `core/services/index.ts` with explicit re-exports of the public surface (`serviceManager`, `ServiceProcess`, `LogLine`, `ServiceStatus`). Make `RingBuffer` and `sanitizeLogText` folder-internal. Apply the same treatment to `ui/components/index.ts` etc. if anything is leaking.
- **Scope:** all `index.ts` barrels under `src/`.
- **Dispatch:** **Parallel-safe**. Run last in the phase — earlier tasks may add or remove things that change the public surface.

---

## Phase 2 — Optional larger refactors

These are not blocking and are nice-to-haves. Each is large enough to deserve its own discussion before kicking off an agent.

### O1. Decompose `ServiceProcess`
- **What:** Pull `baseEnv`, `containedPath`, `setsid` detection into a `spawn.ts` helper. Introduce a generic `Emitter<T>` and replace the three hand-rolled listener Sets. Target reading the class top-to-bottom in ~120 lines.
- **Scope:** `core/services/service-process.ts` (+ new `spawn.ts`, `emitter.ts`).
- **Dispatch:** **Single agent**. Substantial refactor; coordinate with anything else in `service-process.ts`.

### O2. Pick one file-naming convention
- **What:** Either drop the `.component`/`.page` suffixes everywhere, or extend to `tabs.state.tsx`/`services.state.tsx`. Update imports.
- **Scope:** every `src/ui/**` file + barrels.
- **Dispatch:** **Single agent**. Mass rename; do it on a clean tree.

### O3. Promote `serviceManager` from module singleton to provider-owned
- **What:** Construct in `ServicesProvider` (or accept via prop). Removes the dual source of truth and lets tests isolate it. Touches the bootstrap order in `index.tsx`.
- **Scope:** `core/services/service-manager.ts`, `ui/ui-states/services.tsx`, `src/index.tsx`.
- **Dispatch:** **Single agent**. Has architectural implications — discuss before.

### O4. `paths` alias hygiene ✅ (folded into F2, commits ef9c610, f4516ae)
- **What:** Switch `tsconfig.json` paths from explicit `index.ts` to folder-style `"@services/*": ["core/services/*"]`. Trim the trailing blank lines.
- **Scope:** `tsconfig.json` + any imports that change shape.
- **Dispatch:** **Single agent**.

---

## Suggested dispatch flow

1. **Phase 0 (sequential)** — F1, F2, F3, F4 + F5 (bundled), F6.
2. **Phase 1 wave A (parallel agents):** P1.1, P1.2, P1.3, P1.5, P1.6, P1.7, P1.8, P1.9, P1.10, P1.11, P1.13, P1.14, P1.15. (P1.4 + P1.12 together as one agent, since both touch `LogView`.)
3. **Phase 1 wave B (after wave A):** P1.16 (barrel cleanup — needs the dust to settle).
4. **Phase 2** — discuss before kicking off.
