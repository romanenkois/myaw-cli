import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import {
  systemServiceManager,
  type SystemAction,
  type SystemServiceState,
} from '@services';

export interface SystemServiceSummary {
  name: string;
  unit: string;
  description?: string;
  required: boolean;
  state: SystemServiceState;
  enabled?: string;
  busy: boolean;
  lineCount: number;
}

interface SystemServicesContextValue {
  systemServices: SystemServiceSummary[];
  /** Whether the host can manage system services at all (sudo+systemctl). */
  available: boolean;
  run: (name: string, action: SystemAction) => Promise<void>;
  /** Start `name` and resolve whether it reached `active` within the timeout.
   *  Rethrows SudoAuthError so callers can re-prompt. */
  startAndWait: (name: string, timeoutMs?: number) => Promise<boolean>;
}

const SystemServicesContext =
  createContext<SystemServicesContextValue | null>(null);

function snapshot(): SystemServiceSummary[] {
  return systemServiceManager.list().map((s) => ({
    name: s.config.name,
    unit: s.config.unit,
    description: s.config.description,
    required: s.config.required ?? false,
    state: s.state,
    enabled: s.enabled,
    busy: s.busy,
    lineCount: s.buffer.length,
  }));
}

export function SystemServicesProvider({ children }: { children: ReactNode }) {
  const [systemServices, setSystemServices] =
    useState<SystemServiceSummary[]>(snapshot);

  useEffect(() => {
    const refresh = () => setSystemServices(snapshot());
    let lineCountTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleLineCount = () => {
      if (lineCountTimer) return;
      lineCountTimer = setTimeout(() => {
        lineCountTimer = null;
        refresh();
      }, 150);
    };

    const unsubs = systemServiceManager
      .list()
      .flatMap((s) => [s.onState(refresh), s.onLog(scheduleLineCount)]);
    // Ref-counted: starts the unprivileged status poll while mounted.
    const releasePolling = systemServiceManager.acquirePolling();

    return () => {
      if (lineCountTimer) clearTimeout(lineCountTimer);
      for (const u of unsubs) u();
      releasePolling();
    };
  }, []);

  const value = useMemo<SystemServicesContextValue>(
    () => ({
      systemServices,
      available: systemServiceManager.available(),
      run: (n, a) => systemServiceManager.run(n, a),
      startAndWait: (n, t) => systemServiceManager.startAndWait(n, t),
    }),
    [systemServices],
  );

  return (
    <SystemServicesContext.Provider value={value}>
      {children}
    </SystemServicesContext.Provider>
  );
}

export function useSystemServices() {
  const ctx = useContext(SystemServicesContext);
  if (!ctx)
    throw new Error(
      'useSystemServices must be used within <SystemServicesProvider>',
    );
  return ctx;
}
