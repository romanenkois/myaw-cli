import { useEffect, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { colors } from '@styles';
import { useServices, useTabs } from '@ui-states';

const RUNNING_STATES = new Set(['starting', 'running', 'stopping']);

export function Home() {
  const { services, startAll, stopAll, restartAll } = useServices();
  const { current } = useTabs();
  const [message, setMessage] = useState<string | null>(null);

  const running = services.filter((s) => RUNNING_STATES.has(s.status)).length;
  const stopped = services.length - running;

  useInput(
    (input) => {
      if (input === 'a') {
        setMessage(`starting ${services.length} services…`);
        startAll();
      } else if (input === 'x') {
        setMessage(`stopping ${running} services…`);
        void stopAll();
      } else if (input === 'r') {
        setMessage(`restarting ${services.length} services…`);
        void restartAll();
      }
    },
    { isActive: current === 'home' },
  );

  useEffect(() => {
    if (!message) return;
    const t = setTimeout(() => setMessage(null), 1500);
    return () => clearTimeout(t);
  }, [message]);

  return (
    <Box flexDirection="column">
      <Text color={colors.text}>
        {services.length} services configured ·{' '}
        <Text color={colors.success}>{running} running</Text> ·{' '}
        <Text color={colors.textDim}>{stopped} stopped</Text>
      </Text>

      <Box marginTop={1} flexDirection="column">
        <ControlRow keyHint="a" label="start all" />
        <ControlRow keyHint="x" label="stop all" />
        <ControlRow keyHint="r" label="restart all" />
      </Box>

      <Box marginTop={1}>
        <Text color={colors.textDim}>
          press the bracketed key to act on every service at once
        </Text>
      </Box>

      {message && (
        <Box marginTop={1}>
          <Text color={colors.accent}>{message}</Text>
        </Box>
      )}
    </Box>
  );
}

function ControlRow({ keyHint, label }: { keyHint: string; label: string }) {
  return (
    <Box>
      <Text color={colors.bg} backgroundColor={colors.primary} bold>
        {` ${keyHint} `}
      </Text>
      <Text color={colors.text}>{`  ${label}`}</Text>
    </Box>
  );
}
