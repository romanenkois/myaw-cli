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
  App.tsx                   # ServicesProvider → TabsProvider → AppShell (Header/Tabs/Page/Footer)
  core/
    data/services.config.ts # ServiceConfig[] (name, localPath, command, args, env, autoStart) + localPathToRoot + MAX_LOG_LINES
    services/
      service-manager.ts    # singleton `serviceManager`; owns one ServiceProcess per config
      service-process.ts    # Bun.spawn wrapper: env allowlist, setsid process group, SIGTERM→SIGKILL, status FSM, log emit
      ring-buffer.ts        # fixed-capacity circular buffer for log lines
      sanitize.ts           # strips ANSI/C0/C1 control sequences from child output (escape-injection defense)
  ui/
    components/             # Header, Tabs, Footer, LogView
    pages/                  # Home (start/stop/restart all), Statuses (per-service rows), Consoles (live logs)
    ui-states/              # TabsProvider/useTabs, ServicesProvider/useServices (subscribes to ServiceProcess events)
    styles/colors.ts        # shared color tokens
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

## UI conventions

- Three tabs in fixed order: `home`, `statuses`, `consoles`. Tab / Shift+Tab switch; arrow keys are reserved for the active page (row select, log scroll).
- `useInput` handlers always gate on `{ isActive: current === '<tab>' }` so background pages don't eat keystrokes.
- Quit: `q` (immediate) or Escape twice within 2 s. Both call `stopAll()` before `exit()`.
- All colors come from `@styles` `colors` — don't hardcode hex in components.

## Tests

Only `core/services/ring-buffer.test.ts` and `core/services/sanitize.test.ts` exist today; UI is untested. Tests use Bun's runner (`bun test`), not Jest/Vitest.

## Using Bun

Default to Bun, not Node.

- `bun <file>` instead of `node <file>` / `ts-node <file>`
- `bun test` instead of `jest` / `vitest`
- `bun install`, `bun run <script>`, `bunx <pkg>`
- `bun build <file>` instead of webpack/esbuild
- Bun auto-loads `.env` — do not add `dotenv`.

For Bun API details, see `node_modules/bun-types/docs/**.mdx`.
