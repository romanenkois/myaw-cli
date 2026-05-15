import { useEffect, useState } from 'react';
import { Box, Text, useInput, useWindowSize } from 'ink';
import { colors } from '@styles';
import { LogView } from '@components';
import { useServices, useTabs } from '@ui-states';
import type { ServiceStatus } from '@services';

const STATUS_DOT_COLOR: Record<ServiceStatus, string> = {
  idle: colors.textDim,
  starting: colors.warning,
  running: colors.success,
  stopping: colors.warning,
  exited: colors.textDim,
  crashed: colors.danger,
};

export function Consoles() {
  const { services, start, stop, restart } = useServices();
  const { current } = useTabs();
  const { rows } = useWindowSize();
  const [active, setActive] = useState(0);

  useEffect(() => {
    if (active >= services.length) setActive(Math.max(0, services.length - 1));
  }, [services.length, active]);

  useInput(
    (input, _key) => {
      if (services.length === 0) return;
      if (input === '[')
        setActive((i) => (i - 1 + services.length) % services.length);
      else if (input === ']') setActive((i) => (i + 1) % services.length);
      else if (/^[1-9]$/.test(input)) {
        const idx = parseInt(input, 10) - 1;
        if (idx < services.length) setActive(idx);
      } else if (input === 'r') {
        const svc = services[active];
        if (svc) void restart(svc.name);
      } else if (input === 's') {
        const svc = services[active];
        if (!svc) return;
        if (svc.status === 'stopping') return;
        if (svc.status === 'running' || svc.status === 'starting')
          void stop(svc.name);
        else start(svc.name);
      }
    },
    { isActive: current === 'consoles' },
  );

  if (services.length === 0) {
    return <Text color={colors.textDim}>no services configured</Text>;
  }

  // Subtract chrome: outer padding(2), header(5), outer-tabs row(1), separator(1),
  // sub-tab bar(1), sub-tab separator(1), footer(1), hint row(1).
  // The LogView component fills the rest.
  const chromeRows = 5 + 1 + 1 + 1 + 1 + 1 + 1 + 2;
  const viewportHeight = Math.max(3, rows - chromeRows);

  const activeSvc = services[active]!;

  return (
    <Box flexDirection="column" width="100%">
      <Box>
        {services.map((svc, i) => {
          const isActive = i === active;
          const dot = STATUS_DOT_COLOR[svc.status];
          const bg = isActive ? colors.primary : undefined;
          const fg = isActive ? colors.bg : colors.text;
          return (
            <Box key={svc.name} marginRight={1}>
              <Text color={isActive ? colors.bg : dot} backgroundColor={bg}>
                {' ● '}
              </Text>
              <Text color={fg} backgroundColor={bg} bold={isActive}>
                {`${svc.name} `}
              </Text>
            </Box>
          );
        })}
      </Box>
      <Box>
        <Text color={colors.border}>{'─'.repeat(60)}</Text>
      </Box>
      <Box>
        <LogView
          serviceName={activeSvc.name}
          height={viewportHeight}
          active={current === 'consoles'}
        />
      </Box>
      <Box>
        <Text color={colors.textDim}>
          [/] switch · 1-9 jump · r restart · s start/stop · c clear · ↑↓
          PgUp/PgDn scroll · G bottom
        </Text>
      </Box>
    </Box>
  );
}
