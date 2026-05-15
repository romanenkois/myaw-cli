import { useEffect, useMemo, useRef, useState } from 'react';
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

// Coalesce log emissions into one render at most every FLUSH_MS. Without
// this, chatty services produce hundreds of setState calls per second and
// stall Ink's reconciler.
const FLUSH_MS = 60;

export function LogView({ serviceName, height, active }: LogViewProps) {
  const { getProcess } = useServices();
  const proc = getProcess(serviceName);
  const [tick, setTick] = useState(0);
  const [offset, setOffset] = useState(0); // 0 = at bottom
  const [autoscroll, setAutoscroll] = useState(true);
  const flushTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!proc) return;

    const scheduleFlush = () => {
      if (flushTimer.current) return;
      flushTimer.current = setTimeout(() => {
        flushTimer.current = null;
        setTick((n) => n + 1);
      }, FLUSH_MS);
    };

    const unsubLog = proc.onLog(scheduleFlush);
    const unsubClear = proc.onClear(() => {
      setOffset(0);
      setAutoscroll(true);
      setTick((n) => n + 1);
    });

    setTick((n) => n + 1);

    return () => {
      if (flushTimer.current) {
        clearTimeout(flushTimer.current);
        flushTimer.current = null;
      }
      unsubLog();
      unsubClear();
    };
  }, [proc]);

  const lines = useMemo(
    () => (proc ? proc.buffer.toArray() : []),
    [proc, tick],
  );

  const viewHeight = Math.max(1, height);
  const maxOffset = Math.max(0, lines.length - viewHeight);

  useEffect(() => {
    if (autoscroll && offset !== 0) setOffset(0);
    if (offset > maxOffset) setOffset(maxOffset);
  }, [autoscroll, offset, maxOffset]);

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
      } else if (input === 'c') {
        proc?.clear();
      }
    },
    { isActive: active },
  );

  const visible = useMemo(() => {
    const end = lines.length - offset;
    const start = Math.max(0, end - viewHeight);
    return lines.slice(start, end);
  }, [lines, offset, viewHeight]);

  const padCount = Math.max(0, viewHeight - visible.length);

  return (
    <Box flexDirection="column" width="100%" height={viewHeight}>
      {Array.from({ length: padCount }).map((_, i) => (
        <Text key={`pad-${i}`}> </Text>
      ))}
      {visible.map((line) => (
        <Text
          key={line.id}
          color={STREAM_COLOR[line.stream]}
          wrap="truncate-end"
        >
          {line.text || ' '}
        </Text>
      ))}
    </Box>
  );
}
