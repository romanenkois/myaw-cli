import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { Box, Text, useInput } from 'ink';
import { colors } from '@styles';
import type { LogLine } from '@services';
import { useServices } from '@ui-states';

interface LogViewProps {
  serviceName: string;
  height: number;
  active: boolean;
}

const STREAM_COLOR: Record<LogLine['stream'], string> = {
  stdout: colors.text,
  stderr: colors.warning,
  system: colors.primary,
};

// Stable empty reference. `useSyncExternalStore` compares snapshots by
// identity; returning a fresh `[]` on every `getSnapshot` call triggers
// the "getSnapshot should be cached" tearing warning.
const EMPTY: readonly LogLine[] = [];

// Two-tap confirmation windows (ms). Match the Home/Footer idiom.
const CLEAR_CONFIRM_MS = 2000;
const GG_WINDOW_MS = 1000;
// How long the "logs cleared" placeholder lingers after a wipe, until
// the next real log line replaces it.
const CLEAR_TOAST_MS = 1500;

export function LogView({ serviceName, height, active }: LogViewProps) {
  const { getProcess } = useServices();
  const proc = getProcess(serviceName);

  // --- External store subscription ---------------------------------------
  // `proc.buffer.toArray()` allocates a fresh array on every call, which
  // `useSyncExternalStore` rejects. We cache the last snapshot and only
  // refresh it when `subscribe`'s callbacks bump `version`. The cache is
  // keyed by `proc` so swapping services invalidates safely.
  const cacheRef = useRef<{
    proc: typeof proc;
    version: number;
    snapshot: readonly LogLine[];
  }>({ proc: undefined, version: 0, snapshot: EMPTY });
  const versionRef = useRef(0);

  const subscribe = useCallback(
    (onChange: () => void) => {
      if (!proc) return () => {};
      const bump = () => {
        versionRef.current += 1;
        onChange();
      };
      const unsubLog = proc.onLog(bump);
      const unsubClear = proc.onClear(bump);
      return () => {
        unsubLog();
        unsubClear();
      };
    },
    [proc],
  );

  const getSnapshot = useCallback((): readonly LogLine[] => {
    if (!proc) return EMPTY;
    const cache = cacheRef.current;
    if (cache.proc === proc && cache.version === versionRef.current) {
      return cache.snapshot;
    }
    const snapshot = proc.buffer.toArray();
    cacheRef.current = {
      proc,
      version: versionRef.current,
      snapshot,
    };
    return snapshot;
  }, [proc]);

  const lines = useSyncExternalStore(subscribe, getSnapshot);

  // --- Scroll / autoscroll ----------------------------------------------
  const [offset, setOffset] = useState(0); // 0 = at bottom; user-intended
  const [autoscroll, setAutoscroll] = useState(true);

  // Reset scroll state when the underlying buffer is wiped.
  useEffect(() => {
    if (!proc) return;
    return proc.onClear(() => {
      setOffset(0);
      setAutoscroll(true);
    });
  }, [proc]);

  const viewHeight = Math.max(1, height);
  // Derived in render: don't write back to state from an effect.
  const maxOffset = Math.max(0, lines.length - viewHeight);
  const clampedOffset = autoscroll ? 0 : Math.min(offset, maxOffset);

  // --- Two-tap confirmations --------------------------------------------
  const [confirmClear, setConfirmClear] = useState(false);
  const [pendingG, setPendingG] = useState(false);
  const [clearedAt, setClearedAt] = useState<number | null>(null);
  const confirmClearTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingGTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearedToastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (confirmClearTimer.current) clearTimeout(confirmClearTimer.current);
      if (pendingGTimer.current) clearTimeout(pendingGTimer.current);
      if (clearedToastTimer.current) clearTimeout(clearedToastTimer.current);
    };
  }, []);

  // If a real line arrives while the cleared-toast is showing, hide the
  // toast immediately.
  useEffect(() => {
    if (clearedAt !== null && lines.length > 0) {
      setClearedAt(null);
      if (clearedToastTimer.current) {
        clearTimeout(clearedToastTimer.current);
        clearedToastTimer.current = null;
      }
    }
  }, [lines.length, clearedAt]);

  const armClearConfirm = useCallback(() => {
    setConfirmClear(true);
    if (confirmClearTimer.current) clearTimeout(confirmClearTimer.current);
    confirmClearTimer.current = setTimeout(() => {
      setConfirmClear(false);
      confirmClearTimer.current = null;
    }, CLEAR_CONFIRM_MS);
  }, []);

  const armPendingG = useCallback(() => {
    setPendingG(true);
    if (pendingGTimer.current) clearTimeout(pendingGTimer.current);
    pendingGTimer.current = setTimeout(() => {
      setPendingG(false);
      pendingGTimer.current = null;
    }, GG_WINDOW_MS);
  }, []);

  const doClear = useCallback(() => {
    proc?.clear();
    setConfirmClear(false);
    if (confirmClearTimer.current) {
      clearTimeout(confirmClearTimer.current);
      confirmClearTimer.current = null;
    }
    setClearedAt(Date.now());
    if (clearedToastTimer.current) clearTimeout(clearedToastTimer.current);
    clearedToastTimer.current = setTimeout(() => {
      setClearedAt(null);
      clearedToastTimer.current = null;
    }, CLEAR_TOAST_MS);
  }, [proc]);

  useInput(
    (input, key) => {
      if (key.upArrow) {
        setAutoscroll(false);
        setOffset((o) => Math.min(maxOffset, o + 1));
      } else if (key.downArrow) {
        setOffset((o) => {
          const next = Math.max(0, o - 1);
          if (next === 0) setAutoscroll(true);
          return next;
        });
      } else if (key.pageUp) {
        setAutoscroll(false);
        setOffset((o) => Math.min(maxOffset, o + viewHeight));
      } else if (key.pageDown) {
        setOffset((o) => {
          const next = Math.max(0, o - viewHeight);
          if (next === 0) setAutoscroll(true);
          return next;
        });
      } else if (input === 'G') {
        setAutoscroll(true);
        setOffset(0);
        setPendingG(false);
      } else if (input === 'g') {
        // vi-style `gg` → jump to top, disable autoscroll.
        if (pendingG) {
          setAutoscroll(false);
          setOffset(maxOffset);
          setPendingG(false);
          if (pendingGTimer.current) {
            clearTimeout(pendingGTimer.current);
            pendingGTimer.current = null;
          }
        } else {
          armPendingG();
        }
      } else if (input === 'c') {
        if (confirmClear) doClear();
        else armClearConfirm();
      }
    },
    { isActive: active },
  );

  // --- Render -----------------------------------------------------------
  // Top-align until the buffer fills the viewport; once full, behave as a
  // rolling window anchored to `clampedOffset` from the bottom.
  const end = lines.length - clampedOffset;
  const start = Math.max(0, end - viewHeight);
  const visible = lines.slice(start, end);
  const showClearedToast = clearedAt !== null && lines.length === 0;
  const showEmptyPlaceholder =
    lines.length === 0 && !showClearedToast;
  const showConfirmOverlay = confirmClear;

  return (
    <Box flexDirection="column" width="100%" height={viewHeight}>
      {showEmptyPlaceholder && (
        <Text color={colors.textDim} dimColor>
          no log output yet
        </Text>
      )}
      {showClearedToast && (
        <Text color={colors.textDim} dimColor>
          logs cleared
        </Text>
      )}
      {visible.map((line) => (
        <Text
          key={line.id}
          color={STREAM_COLOR[line.stream]}
          wrap="truncate-end"
        >
          {line.text || ' '}
        </Text>
      ))}
      {showConfirmOverlay && (
        <Text color={colors.warning}>press c again to clear</Text>
      )}
    </Box>
  );
}
