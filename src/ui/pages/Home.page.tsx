import { useEffect, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { colors, isActiveStatus } from '@styles';
import { useServices, useTabs } from '@ui-states';

type PendingConfirm = 'restart' | 'stop' | null;

export function Home() {
  const { services, startAll, stopAll, restartAll } = useServices();
  const { current } = useTabs();
  const [message, setMessage] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingConfirm>(null);

  const running = services.filter((s) => isActiveStatus(s.status)).length;
  const stopped = services.length - running;

  useInput(
    (input) => {
      // Uppercase = act on every service. `S` is idempotent (start() guards
      // running/starting/stopping in service-process.ts) so it fires
      // immediately. `R` and `X` have full-fleet blast radius, so they
      // require a 2s double-tap to confirm.
      if (input === 'S') {
        setPending(null);
        setMessage(`starting ${services.length} services…`);
        startAll();
      } else if (input === 'X') {
        if (pending === 'stop') {
          setPending(null);
          setMessage(`stopping ${running} services…`);
          void stopAll();
        } else {
          setPending('stop');
        }
      } else if (input === 'R') {
        if (pending === 'restart') {
          setPending(null);
          setMessage(`restarting ${services.length} services…`);
          void restartAll();
        } else {
          setPending('restart');
        }
      }
    },
    { isActive: current === 'home' },
  );

  useEffect(() => {
    if (!message) return;
    const t = setTimeout(() => setMessage(null), 1500);
    return () => clearTimeout(t);
  }, [message]);

  useEffect(() => {
    if (!pending) return;
    const t = setTimeout(() => setPending(null), 2000);
    return () => clearTimeout(t);
  }, [pending]);

  return (
    <Box flexDirection="column">
      <Text color={colors.text}>
        {services.length} services configured ·{' '}
        <Text color={colors.success}>{running} running</Text> ·{' '}
        <Text color={colors.textDim}>{stopped} stopped</Text>
      </Text>

      <Box marginTop={1} flexDirection="column">
        <ControlRow keyHint="S" label="start all" />
        <ControlRow keyHint="X" label="stop all" />
        <ControlRow keyHint="R" label="restart all" />
      </Box>

      <Box marginTop={1}>
        <Text color={colors.textDim}>
          hold Shift + letter to act on every service
        </Text>
      </Box>

      {pending && (
        <Box marginTop={1}>
          <Text color={colors.text}>
            press {pending === 'stop' ? 'X' : 'R'} <Text underline>again</Text>{' '}
            within 2s to {pending === 'stop' ? 'stop' : 'restart'} every service
          </Text>
        </Box>
      )}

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
