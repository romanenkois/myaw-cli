# myaw-cli — Implementation Plan

## Goal

A terminal UI (Ink + React) that launches the services listed in `src/core/data/services.config.ts`, captures their stdout/stderr, and exposes them through three pages:

- **Home** — global controls: start all / stop all / restart all.
- **Statuses** — list of every configured service with live status, PID, uptime, URL.
- **Consoles** — one captured console per service, switchable via a sub-tab bar, with scrollback preserved up to a configured maximum number of lines.

The outer tab bar (`home` / `statuses` / `consoles`) already exists. This plan fills in real behavior.

---

## 1. Config changes — `src/core/data/services.config.ts`

Extend `ServiceConfig` so spawning is unambiguous and the log buffer is bounded.

```ts
export interface ServiceConfig {
  name: string;
  localPath: string;          // joined with localPathToRoot
  description?: string;
  url: string;
  command: string;            // e.g. "npm"
  args: string[];             // e.g. ["run", "dev"]
  env?: Record<string, string>;
  autoStart?: boolean;        // default false; Home page also has start-all
}

export const MAX_LOG_LINES = 5000; // ring buffer cap per service
```

Migrate the existing `commandToStart: 'npm run dev'` entry into `command: 'npm', args: ['run', 'dev']`.

---

## 2. Process layer — `src/core/services/`

### 2.1 `ring-buffer.ts`
Fixed-capacity ring buffer. API: `push(item)`, `toArray()`, `length`, `clear()`.

### 2.2 `service-process.ts`
One instance per `ServiceConfig`. Owns:

```ts
type ServiceStatus = 'idle' | 'starting' | 'running' | 'exited' | 'crashed';
type LogStream = 'stdout' | 'stderr' | 'system';
interface LogLine { ts: number; stream: LogStream; text: string }

class ServiceProcess {
  readonly config: ServiceConfig;
  status: ServiceStatus;
  pid?: number;
  exitCode?: number;
  startedAt?: number;
  readonly buffer: RingBuffer<LogLine>; // capacity = MAX_LOG_LINES

  start(): void;
  stop(): Promise<void>;
  restart(): Promise<void>;

  onLog(cb: (line: LogLine) => void): () => void;     // unsubscribe
  onStatus(cb: (s: ServiceStatus) => void): () => void;
}
```

Implementation notes:
- Spawn with `Bun.spawn({ cmd: [command, ...args], cwd: join(localPathToRoot, localPath), stdout: 'pipe', stderr: 'pipe', env: { ...process.env, FORCE_COLOR: '1', ...config.env } })`.
- Read each stream as `ReadableStream` → `TextDecoder` → split on `\n` → push `LogLine` and notify subscribers.
- Emit a synthetic `system` log on start (`"$ npm run dev"`) and on exit (`"exited with code N"`).
- Always preserve history in the ring buffer — subscribers receive only *new* lines; late subscribers read `buffer.toArray()` on mount.
- On `stop()`: send `SIGTERM` to the process group (spawn detached, `process.kill(-pid, 'SIGTERM')`), wait up to 2s, then `SIGKILL`. This is required because `npm run dev` forks a child that won't die from a plain SIGTERM to npm.

### 2.3 `service-manager.ts`
Module-level singleton.

```ts
class ServiceManager {
  list(): ServiceProcess[];
  get(name: string): ServiceProcess | undefined;
  start(name: string): void;
  stop(name: string): Promise<void>;
  restart(name: string): Promise<void>;
  startAll(): void;
  stopAll(): Promise<void>;
}
export const serviceManager: ServiceManager;
```

Constructed from `servicesConfig` at import time. No services started until told.

### 2.4 `index.ts` re-exports
Export `serviceManager`, types, and `MAX_LOG_LINES` through `@services`.

---

## 3. Lifecycle wiring

### 3.1 `src/index.tsx`
- Import `serviceManager` (instantiation is a side effect of the import).
- Optionally call `serviceManager.startAll()` for any service with `autoStart: true`.
- Register `process.on('SIGINT')` → `await serviceManager.stopAll()` → `process.exit(0)`.

### 3.2 `Footer.component.tsx`
On second Escape, call `serviceManager.stopAll()` before `exit()`. Show a transient "stopping services…" message while it awaits.

### 3.3 Stdout hygiene
Ink owns the terminal — internal logging must never go to `console.log`. Anything we want to log goes through the manager's `system` stream or to a file under `.myaw-cli/`.

---

## 4. React state bridge — `src/ui/state/services.tsx`

A `ServicesProvider` that:
- On mount, snapshots `serviceManager.list()` summaries into React state: `{ name, status, pid, startedAt, exitCode, lineCount }[]`.
- Subscribes to each `ServiceProcess`'s status + log events. Status changes update state immediately; `lineCount` updates are debounced (~100ms) to keep renders cheap.
- Exposes `useServices()` returning `{ services, start, stop, restart, startAll, stopAll }`.

**Log lines themselves stay out of React state** — they live in the ring buffer and are read directly by the `LogView` component. React state only carries summaries.

Wire `ServicesProvider` inside `App.tsx`, outside `TabsProvider`.

Update `src/ui/state/index.ts` to export the new hook.

---

## 5. UI — Home page (`src/ui/pages/Home.page.tsx`)

Global controls.

Layout:
```
tynka chat cli

  3 services configured · 2 running · 1 stopped

  [ a ] start all      [ x ] stop all      [ r ] restart all

  press the bracketed key, or use arrows to focus and Enter
```

Behavior:
- `useInput`: keys `a` / `x` / `r` call `startAll` / `stopAll` / restart-all via `useServices()`.
- Show a short transient message after each action ("starting 3 services…", clears on next status change).
- Only consume keys when the active outer tab is `home` (gate with `useTabs()`).

---

## 6. UI — Statuses page (`src/ui/pages/Statuses.page.tsx`)

List of services from `useServices()`.

Layout (one row per service):
```
●  Main API       running   pid 12345   up 0m 42s   http://localhost:3000
○  Client         stopped                                http://localhost:4200
✕  Worker        crashed   exit 1                        —
```

- Status glyph + color (green `running`, grey `idle`/`stopped`, yellow `starting`, red `crashed`).
- Uptime computed from `startedAt`, refreshed every 1s via a local `setInterval`.
- Keybindings (gated on `current === 'statuses'`):
  - `↑` / `↓` move selection
  - `Enter` switch outer tab to `consoles` and select this service's sub-tab
  - `s` start or stop the selected service (toggle by status)
  - `r` restart selected
- Selection state is local to the page.

---

## 7. UI — Consoles page (`src/ui/pages/Consoles.page.tsx`)

The headline feature. Sub-tab bar on top, log view below.

### 7.1 Sub-tab bar
- One chip per service, same visual style as `Tabs.component.tsx`, with a status dot prefix.
- Active sub-tab tracked in local state, default = first service.
- Keys (gated on `current === 'consoles'`):
  - `1`–`9` jump to service N
  - `[` / `]` previous / next service (avoid conflicting with outer Tab/Shift+Tab)
  - `r` restart current service
  - `s` start/stop current service
  - `c` clear *view only* (does not touch the ring buffer)
  - `G` jump to bottom (re-enable autoscroll)
  - `↑` / `↓` / `PgUp` / `PgDn` scroll (disables autoscroll until `G`)

### 7.2 LogView component — `src/ui/components/LogView.component.tsx`

```ts
<LogView serviceName={name} />
```

Responsibilities:
- On mount or when `serviceName` changes:
  - `const proc = serviceManager.get(name)`
  - Seed local state with `proc.buffer.toArray()`.
  - Subscribe with `proc.onLog(line => append)`; unsubscribe on cleanup.
- Local state:
  - `lines: LogLine[]`
  - `scrollOffset: number` (0 = bottom)
  - `autoscroll: boolean` (true when at bottom)
- Rendering:
  - Read `rows` from `useWindowSize()`, subtract space used by header + outer tabs + separator + sub-tab bar + footer to compute viewport height.
  - Slice `lines` to that height starting from `scrollOffset`.
  - Render each line with `<Text>` — ANSI color codes from children pass through; if a service emits codes that break Ink, strip with a small regex on ingest.
- The ring buffer (`MAX_LOG_LINES`) is the source of truth for history. Switching sub-tabs and coming back re-seeds from the buffer, so scrollback survives navigation.

### 7.3 Layout sketch
```
[ home ]  [ statuses ]  [*consoles*]
──────────────────────────────────────────────
 ● Main API   ○ Client   ✕ Worker
──────────────────────────────────────────────
 [system] $ npm run dev
 [stdout] > myaw-main-api@0.1.0 dev
 [stdout] > tsx watch src/index.ts
 …
                                  to exit press Escape twice
```

---

## 8. Build order

1. `RingBuffer` + types.
2. `ServiceProcess` + `ServiceManager`. Smoke-test in a throwaway script (`bun run` a small file that starts one service and prints lines).
3. `ServicesProvider` + `useServices`, wired into `App.tsx`.
4. `Consoles` page rewrite (sub-tabs + `LogView`) — this is the visible payoff.
5. SIGINT / Footer-exit graceful shutdown.
6. `Home` page controls.
7. `Statuses` page list + navigation.
8. Polish: status glyphs, uptime, autoscroll affordances, key hints.

---

## 9. Known gotchas

- **No real PTY.** This is captured stdout, not an interactive terminal. Sufficient for `npm run dev` / `ng serve`. If real TTY behavior is later needed, swap `Bun.spawn` for `node-pty`; the rest of the architecture stays.
- **Process tree cleanup.** Always signal the process group (`kill(-pid)`) — npm/ng leave grandchildren otherwise.
- **Ink + stdout.** No stray `console.log` anywhere in our code; it corrupts the render.
- **Render perf.** Don't put log lines in React state. The `LogView` keeps them local and renders only the visible slice.
- **Resize.** Recompute viewport from `useWindowSize().rows` every render — don't cache.
- **Input scoping.** Every `useInput` consumer must check the active outer tab so keys don't fire on the wrong page.
