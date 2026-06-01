import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import {
  serviceManager,
  type ServiceProcess,
  type ServiceStatus,
} from '@services';

export interface ServiceSummary {
  name: string;
  url?: string;
  localPath: string;
  status: ServiceStatus;
  pid?: number;
  startedAt?: number;
  exitCode?: number;
  exitSignal?: string;
  lineCount: number;
}

interface ServicesContextValue {
  services: ServiceSummary[];
  start: (name: string) => void;
  stop: (name: string) => Promise<void>;
  restart: (name: string) => Promise<void>;
  startAll: () => void;
  stopAll: () => Promise<void>;
  restartAll: () => Promise<void>;
  getProcess: (name: string) => ServiceProcess | undefined;
}

const ServicesContext = createContext<ServicesContextValue | null>(null);

function snapshot(): ServiceSummary[] {
  return serviceManager.list().map((p) => ({
    name: p.config.name,
    url: p.config.url,
    localPath: p.config.localPath,
    status: p.status,
    pid: p.pid,
    startedAt: p.startedAt,
    exitCode: p.exitCode,
    exitSignal: p.exitSignal,
    lineCount: p.buffer.length,
  }));
}

export function ServicesProvider({ children }: { children: ReactNode }) {
  const [services, setServices] = useState<ServiceSummary[]>(snapshot);

  useEffect(() => {
    const refresh = () => setServices(snapshot());
    let lineCountTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleLineCount = () => {
      if (lineCountTimer) return;
      lineCountTimer = setTimeout(() => {
        lineCountTimer = null;
        refresh();
      }, 150);
    };

    const unsubs = serviceManager
      .list()
      .flatMap((p) => [p.onStatus(refresh), p.onLog(scheduleLineCount)]);

    return () => {
      if (lineCountTimer) clearTimeout(lineCountTimer);
      for (const u of unsubs) u();
    };
  }, []);

  const value = useMemo<ServicesContextValue>(
    () => ({
      services,
      start: (n) => serviceManager.start(n),
      stop: (n) => serviceManager.stop(n),
      restart: (n) => serviceManager.restart(n),
      startAll: () => serviceManager.startAll(),
      stopAll: () => serviceManager.stopAll(),
      restartAll: () => serviceManager.restartAll(),
      getProcess: (n) => serviceManager.get(n),
    }),
    [services],
  );

  return (
    <ServicesContext.Provider value={value}>
      {children}
    </ServicesContext.Provider>
  );
}

export function useServices() {
  const ctx = useContext(ServicesContext);
  if (!ctx)
    throw new Error('useServices must be used within <ServicesProvider>');
  return ctx;
}
