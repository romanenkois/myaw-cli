import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { sudoSession } from '@services';

/**
 * Owns the lazy "ask the operator for their sudo password" flow.
 *
 * The password itself never lives in React state — `submit()` hands it
 * straight to {@link sudoSession} (memory only). This context only tracks
 * *whether* the modal is open and resolves the in-flight request.
 */
interface SudoContextValue {
  /** True while the password modal should be shown. */
  pending: boolean;
  /**
   * Resolve immediately if a password is already cached; otherwise open the
   * modal and resolve once the operator submits (true) or cancels (false).
   */
  ensureSudo: () => Promise<boolean>;
  /** Called by the modal: cache the password and close. */
  submit: (password: string) => void;
  /** Called by the modal: close without setting a password. */
  cancel: () => void;
}

const SudoContext = createContext<SudoContextValue | null>(null);

export function SudoProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState(false);
  const resolverRef = useRef<((ok: boolean) => void) | null>(null);

  const settle = useCallback((ok: boolean) => {
    const resolve = resolverRef.current;
    resolverRef.current = null;
    setPending(false);
    resolve?.(ok);
  }, []);

  const ensureSudo = useCallback(() => {
    if (sudoSession.hasPassword()) return Promise.resolve(true);
    // Coalesce concurrent callers (e.g. the magic button starting several
    // units) onto the single in-flight prompt.
    if (resolverRef.current) {
      return new Promise<boolean>((resolve) => {
        const prev = resolverRef.current!;
        resolverRef.current = (ok) => {
          prev(ok);
          resolve(ok);
        };
      });
    }
    return new Promise<boolean>((resolve) => {
      resolverRef.current = resolve;
      setPending(true);
    });
  }, []);

  const submit = useCallback(
    (password: string) => {
      sudoSession.setPassword(password);
      settle(true);
    },
    [settle],
  );

  const cancel = useCallback(() => settle(false), [settle]);

  const value = useMemo<SudoContextValue>(
    () => ({ pending, ensureSudo, submit, cancel }),
    [pending, ensureSudo, submit, cancel],
  );

  return <SudoContext.Provider value={value}>{children}</SudoContext.Provider>;
}

export function useSudo() {
  const ctx = useContext(SudoContext);
  if (!ctx) throw new Error('useSudo must be used within <SudoProvider>');
  return ctx;
}
