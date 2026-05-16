import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { openVsCode } from '@data';
import { SudoAuthError, launchVsCode } from '@services';
import { useServices } from './services';
import { useSudo } from './sudo';
import { useSystemServices } from './system-services';

/**
 * The "Just start all" orchestration.
 *
 * Lives in a provider (above AppShell) on purpose: the sudo password modal
 * swaps the page out, so a Home-local state machine would be torn down
 * mid-sequence. Phase/detail here survive that remount, so progress keeps
 * rendering across the prompt.
 *
 * Sequence: required system units (abort the whole thing if any fails) →
 * optional system units (best-effort) → app services → optionally VS Code.
 */
export type JustStartPhase =
  | 'idle'
  | 'system'
  | 'app'
  | 'editor'
  | 'done'
  | 'aborted';

interface JustStartContextValue {
  phase: JustStartPhase;
  detail: string;
  running: boolean;
  start: () => void;
}

const JustStartContext = createContext<JustStartContextValue | null>(null);

export function JustStartProvider({ children }: { children: ReactNode }) {
  const { startAll } = useServices();
  const {
    systemServices,
    available: systemAvailable,
    startAndWait,
  } = useSystemServices();
  const { ensureSudo } = useSudo();

  const [phase, setPhase] = useState<JustStartPhase>('idle');
  const [detail, setDetail] = useState('');
  const runningRef = useRef(false);
  const [running, setRunning] = useState(false);

  // Latest system-service snapshot without making `start` depend on it (and
  // without re-creating the callback every poll tick).
  const sysRef = useRef(systemServices);
  sysRef.current = systemServices;

  const start = useCallback(() => {
    if (runningRef.current) return;
    runningRef.current = true;
    setRunning(true);

    void (async () => {
      try {
        const units = systemAvailable ? sysRef.current : [];
        const required = units.filter((u) => u.required);
        const optional = units.filter((u) => !u.required);

        // Bring up system units first (only if any aren't already active).
        if (units.some((u) => u.state !== 'active')) {
          setPhase('system');

          for (const u of required) {
            if (u.state === 'active') continue;
            setDetail(`starting ${u.name} (required)…`);
            const ok = await startWithReprompt(
              u.name,
              startAndWait,
              ensureSudo,
            );
            if (!ok) {
              setPhase('aborted');
              setDetail(
                `aborted — required service "${u.name}" did not start`,
              );
              return;
            }
          }

          for (const u of optional) {
            if (u.state === 'active') continue;
            setDetail(`starting ${u.name}…`);
            // Best-effort: an optional unit failing never aborts.
            await startWithReprompt(u.name, startAndWait, ensureSudo).catch(
              () => false,
            );
          }
        }

        setPhase('app');
        setDetail('starting app services…');
        startAll();

        if (openVsCode) {
          setPhase('editor');
          setDetail('opening VS Code…');
          const res = await launchVsCode();
          if (res.ok) {
            setDetail(res.skipped ? 'VS Code already open' : 'opened VS Code');
          } else {
            // Editor failure is not fatal — services are already up.
            setDetail(`VS Code skipped: ${res.detail}`);
          }
        }

        setPhase('done');
        setDetail('all set');
      } finally {
        runningRef.current = false;
        setRunning(false);
      }
    })();
  }, [startAll, startAndWait, ensureSudo, systemAvailable]);

  const value = useMemo<JustStartContextValue>(
    () => ({ phase, detail, running, start }),
    [phase, detail, running, start],
  );

  return (
    <JustStartContext.Provider value={value}>
      {children}
    </JustStartContext.Provider>
  );
}

/** Start one unit, (re-)prompting for the sudo password on auth failure. */
async function startWithReprompt(
  name: string,
  startAndWait: (name: string, timeoutMs?: number) => Promise<boolean>,
  ensureSudo: () => Promise<boolean>,
): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const ok = await ensureSudo();
    if (!ok) return false; // operator cancelled the prompt
    try {
      return await startAndWait(name);
    } catch (err) {
      if (err instanceof SudoAuthError) continue; // cleared → re-prompt
      return false;
    }
  }
  return false;
}

export function useJustStart() {
  const ctx = useContext(JustStartContext);
  if (!ctx)
    throw new Error('useJustStart must be used within <JustStartProvider>');
  return ctx;
}
