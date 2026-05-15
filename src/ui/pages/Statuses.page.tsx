import { useEffect, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { colors } from '@styles';
import { useServices, useTabs, type ServiceSummary } from '@ui-states';
import type { ServiceStatus } from '@services';

const STATUS_GLYPH: Record<ServiceStatus, string> = {
  idle: '○',
  starting: '◐',
  running: '●',
  stopping: '◑',
  exited: '○',
  crashed: '✕',
};

const STATUS_COLOR: Record<ServiceStatus, string> = {
  idle: colors.textDim,
  starting: colors.warning,
  running: colors.success,
  stopping: colors.warning,
  exited: colors.textDim,
  crashed: colors.danger,
};

const LIVE_STATES = new Set<ServiceStatus>(['running', 'starting', 'stopping']);

function uptime(startedAt: number | undefined, status: ServiceStatus): string {
  if (!startedAt || !LIVE_STATES.has(status)) return '—';
  const s = Math.floor((Date.now() - startedAt) / 1000);
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  if (h > 0) return `${h}h ${m % 60}m`;
  if (m > 0) return `${m}m ${s % 60}s`;
  return `${s}s`;
}

export function Statuses() {
  const { services, start, stop, restart } = useServices();
  const { current, setCurrent } = useTabs();
  const [selected, setSelected] = useState(0);
  const [, force] = useState(0);

  // Only tick the uptime clock when at least one service has a live status —
  // otherwise we re-render once a second for nothing.
  const hasLive = services.some((s) => LIVE_STATES.has(s.status));
  useEffect(() => {
    if (!hasLive) return;
    const id = setInterval(() => force((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [hasLive]);

  useEffect(() => {
    if (selected >= services.length)
      setSelected(Math.max(0, services.length - 1));
  }, [services.length, selected]);

  useInput(
    (input, key) => {
      if (key.upArrow) setSelected((s) => Math.max(0, s - 1));
      else if (key.downArrow)
        setSelected((s) => Math.min(services.length - 1, s + 1));
      else if (key.return) setCurrent('consoles');
      else if (input === 's') {
        const svc = services[selected];
        if (!svc) return;
        if (svc.status === 'stopping') return;
        if (svc.status === 'running' || svc.status === 'starting')
          void stop(svc.name);
        else start(svc.name);
      } else if (input === 'r') {
        const svc = services[selected];
        if (svc) void restart(svc.name);
      }
    },
    { isActive: current === 'statuses' },
  );

  if (services.length === 0) {
    return <Text color={colors.textDim}>no services configured</Text>;
  }

  return (
    <Box flexDirection="column">
      {services.map((svc, i) => (
        <ServiceRow key={svc.name} svc={svc} selected={i === selected} />
      ))}
      <Box marginTop={1}>
        <Text color={colors.textDim}>
          ↑/↓ select · Enter open console · s start/stop · r restart
        </Text>
      </Box>
    </Box>
  );
}

function ServiceRow({
  svc,
  selected,
}: {
  svc: ServiceSummary;
  selected: boolean;
}) {
  const glyph = STATUS_GLYPH[svc.status];
  const color = STATUS_COLOR[svc.status];
  const detail =
    svc.status === 'crashed' && svc.exitCode !== undefined
      ? `exit ${svc.exitCode}`
      : svc.pid !== undefined
        ? `pid ${svc.pid}`
        : '';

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
        <Text color={colors.textDim}>{uptime(svc.startedAt, svc.status)}</Text>
      </Box>
      <Box>
        <Text color={colors.textDim}>{svc.url}</Text>
      </Box>
    </Box>
  );
}
