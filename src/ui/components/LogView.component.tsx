import { useEffect, useMemo, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { colors } from '@styles';
import { serviceManager, type LogLine } from '@services';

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

export function LogView({ serviceName, height, active }: LogViewProps) {
  const [lines, setLines] = useState<LogLine[]>([]);
  const [offset, setOffset] = useState(0); // 0 = at bottom
  const [autoscroll, setAutoscroll] = useState(true);

  useEffect(() => {
    const proc = serviceManager.get(serviceName);
    if (!proc) return;

    setLines(proc.buffer.toArray());

    const unsub = proc.onLog((line) => {
      setLines((prev) => {
        const next = prev.length >= proc.buffer.capacity ? prev.slice(1) : prev.slice();
        next.push(line);
        return next;
      });
    });

    return unsub;
  }, [serviceName]);

  useEffect(() => {
    if (autoscroll) setOffset(0);
  }, [lines, autoscroll]);

  const viewHeight = Math.max(1, height);
  const maxOffset = Math.max(0, lines.length - viewHeight);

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
        setLines([]);
        setOffset(0);
        setAutoscroll(true);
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
      {visible.map((line, i) => (
        <Text key={`${line.ts}-${i}`} color={STREAM_COLOR[line.stream]} wrap="truncate-end">
          {line.text || ' '}
        </Text>
      ))}
    </Box>
  );
}
