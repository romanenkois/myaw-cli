import {
  createContext,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { useServices, type ServiceSummary } from './services';

interface SelectedServiceContextValue {
  selectedIndex: number;
  setSelectedIndex: (i: number) => void;
  selected: ServiceSummary | undefined;
}

const SelectedServiceContext =
  createContext<SelectedServiceContextValue | null>(null);

export function SelectedServiceProvider({ children }: { children: ReactNode }) {
  const { services } = useServices();
  const [rawIndex, setRawIndex] = useState(0);

  // Clamp inline on every render rather than via effect so consumers never
  // observe an out-of-range index.
  const maxIndex = Math.max(0, services.length - 1);
  const selectedIndex = Math.min(Math.max(0, rawIndex), maxIndex);
  const selected = services[selectedIndex];

  const value = useMemo<SelectedServiceContextValue>(
    () => ({
      selectedIndex,
      setSelectedIndex: setRawIndex,
      selected,
    }),
    [selectedIndex, selected],
  );

  return (
    <SelectedServiceContext.Provider value={value}>
      {children}
    </SelectedServiceContext.Provider>
  );
}

export function useSelectedService() {
  const ctx = useContext(SelectedServiceContext);
  if (!ctx)
    throw new Error(
      'useSelectedService must be used within <SelectedServiceProvider>',
    );
  return ctx;
}
