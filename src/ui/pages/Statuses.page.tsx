import { memo, useEffect, useState } from 'react';
import { Box, Text, useInput, useWindowSize } from 'ink';
import { colors, STATUS_COLOR, STATUS_GLYPH, isActiveStatus } from '@styles';
import {
  useSelectedService,
  useServices,
  useTabs,
  type ServiceSummary,
} from '@ui-states';
import type { ServiceStatus } from '@services';

/**
 * Returns `Date.now()` ticked every `intervalMs` milliseconds. Pass `null` to
 * disable the interval entirely (useful for rows in a terminal state — they
 * shouldn't re-render once a second for nothing).
 */
function useNow(intervalMs: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (intervalMs == null) return;
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

function formatUptime(elapsedMs: number): string {
  const s = Math.floor(elapsedMs / 1000);
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  if (h > 0) return `${h}h ${m % 60}m`;
  if (m > 0) return `${m}m ${s % 60}s`;
  return `${s}s`;
}

function uptime(
  startedAt: number | undefined,
  status: ServiceStatus,
  now: number,
): string {
  if (!startedAt || !isActiveStatus(status)) return '—';
  return formatUptime(now - startedAt);
}

const STARTING_GLYPHS = ['◐', '◓', '◑', '◒'] as const;
const STARTING_FRAME_MS = 300;

// Columns rendered before the URL cell: the six leading <Box> widths
// (2 + 3 + 18 + 10 + 14 + 12 = 59) plus the AppShell's padding={1} on both
// sides. The URL gets whatever horizontal space is left.
const URL_COLUMN_OFFSET = 59 + 2;

const ESC = '';
const BEL = '';

/**
 * Wrap `label` in an OSC 8 terminal hyperlink that always points at the full
 * `href`. The visible label can be truncated freely — Ctrl+click still opens
 * `href` because the link target rides out-of-band in the escape sequence,
 * independent of however many characters the terminal actually shows.
 */
function hyperlink(href: string, label: string): string {
  return `${ESC}]8;;${href}${BEL}${label}${ESC}]8;;${BEL}`;
}

/** Clip `text` to `max` columns, appending `…` when it doesn't fit. */
function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  if (max <= 1) return '…';
  return `${text.slice(0, max - 1)}…`;
}

export function Statuses() {
  const { services, start, stop, restart } = useServices();
  const { current, setCurrent } = useTabs();
  const { selectedIndex, setSelectedIndex } = useSelectedService();

  useInput(
    (input, key) => {
      // Empty config: don't react to keys — there's nothing to act on.
      if (services.length === 0) return;
      if (key.upArrow) setSelectedIndex(Math.max(0, selectedIndex - 1));
      else if (key.downArrow)
        setSelectedIndex(Math.min(services.length - 1, selectedIndex + 1));
      else if (key.return) setCurrent('consoles');
      else if (input === 's') {
        const svc = services[selectedIndex];
        if (!svc) return;
        if (svc.status === 'stopping') return;
        if (svc.status === 'running' || svc.status === 'starting')
          void stop(svc.name);
        else start(svc.name);
      } else if (input === 'r') {
        const svc = services[selectedIndex];
        if (!svc) return;
        if (svc.status === 'stopping') return;
        void restart(svc.name);
      }
    },
    { isActive: current === 'statuses' },
  );

  if (services.length === 0) {
    return (
      <Text color={colors.textDim}>
        no services configured — edit src/core/data/services.config.ts
      </Text>
    );
  }

  return (
    <Box flexDirection="column">
      {services.map((svc, i) => (
        <ServiceRow key={svc.name} svc={svc} selected={i === selectedIndex} />
      ))}
      <Box marginTop={1}>
        <Text color={colors.textDim}>
          ↑/↓ select · Enter open console · s start/stop · r restart
        </Text>
      </Box>
    </Box>
  );
}

const ServiceRow = memo(function ServiceRow({
  svc,
  selected,
}: {
  svc: ServiceSummary;
  selected: boolean;
}) {
  // Tick uptime every second only while the service is live; terminal/idle
  // rows pass `null` and don't schedule a timer at all.
  const uptimeNow = useNow(isActiveStatus(svc.status) ? 1000 : null);
  // Independent faster tick that drives the starting-glyph animation, gated
  // on `starting` so other rows don't pay for it.
  const glyphNow = useNow(svc.status === 'starting' ? STARTING_FRAME_MS : null);
  // Re-renders on terminal resize so the URL clip width stays accurate.
  const { columns } = useWindowSize();

  const glyph =
    svc.status === 'starting'
      ? STARTING_GLYPHS[
          Math.floor(glyphNow / STARTING_FRAME_MS) % STARTING_GLYPHS.length
        ]
      : STATUS_GLYPH[svc.status];
  const color = STATUS_COLOR[svc.status];

  const isTerminal =
    svc.status === 'crashed' ||
    svc.status === 'exited' ||
    svc.status === 'stopped';

  let detail = '';
  if (isTerminal) {
    if (svc.exitCode !== undefined) detail = `exit ${svc.exitCode}`;
    else if (svc.exitSignal !== undefined) detail = `signal ${svc.exitSignal}`;
  } else if (svc.status === 'starting' && svc.startedAt) {
    // Show elapsed time during slow spawns so the user gets feedback.
    detail = `${Math.floor((glyphNow - svc.startedAt) / 1000)}s`;
  } else if (svc.pid !== undefined) {
    detail = `pid ${svc.pid}`;
  }

  const urlMax = columns - URL_COLUMN_OFFSET;

  return (
    <Box>
      <Box width={2}>
        <Text color={selected ? colors.accent : colors.textDim}>
          {selected ? '›' : ' '}
        </Text>
      </Box>
      <Box width={3}>
        <Text color={color}>{glyph}</Text>
      </Box>
      <Box width={18}>
        <Text color={colors.text} bold={selected}>
          {svc.name}
        </Text>
      </Box>
      <Box width={10}>
        <Text color={color}>{svc.status}</Text>
      </Box>
      <Box width={14}>
        <Text color={colors.textDim}>{detail}</Text>
      </Box>
      <Box width={12}>
        <Text color={colors.textDim}>
          {uptime(svc.startedAt, svc.status, uptimeNow)}
        </Text>
      </Box>
      <Box>
        {/* wrap="truncate" is a safety net; we pre-clip so the OSC 8 escape
            (carrying the full URL) is never sliced and the link stays whole. */}
        <Text color={colors.textDim} wrap="truncate">
          {svc.url && urlMax >= 1
            ? hyperlink(svc.url, clip(svc.url, urlMax))
            : ''}
        </Text>
      </Box>
    </Box>
  );
});
