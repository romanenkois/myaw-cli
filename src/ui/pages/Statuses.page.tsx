import { useEffect, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { colors, STATUS_COLOR, STATUS_GLYPH, isActiveStatus } from '@styles';
import {
  useSelectedService,
  useServices,
  useTabs,
  type ServiceSummary,
} from '@ui-states';
import type { ServiceStatus } from '@services';

function uptime(startedAt: number | undefined, status: ServiceStatus): string {
  if (!startedAt || !isActiveStatus(status)) return '—';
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
  const { selectedIndex, setSelectedIndex } = useSelectedService();
  const [, force] = useState(0);

  // Only tick the uptime clock when at least one service has a live status —
  // otherwise we re-render once a second for nothing.
  const hasLive = services.some((s) => isActiveStatus(s.status));
  useEffect(() => {
    if (!hasLive) return;
    const id = setInterval(() => force((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [hasLive]);

  useInput(
    (input, key) => {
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
    return <Text color={colors.textDim}>no services configured</Text>;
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

function ServiceRow({
  svc,
  selected,
}: {
  svc: ServiceSummary;
  selected: boolean;
}) {
  const glyph = STATUS_GLYPH[svc.status];
  const color = STATUS_COLOR[svc.status];
  const isTerminal =
    svc.status === 'crashed' ||
    svc.status === 'exited' ||
    svc.status === 'stopped';
  const detail = isTerminal
    ? svc.exitCode !== undefined
      ? `exit ${svc.exitCode}`
      : svc.exitSignal !== undefined
        ? `signal ${svc.exitSignal}`
        : ''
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
