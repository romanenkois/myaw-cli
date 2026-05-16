import { useEffect, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { colors } from '@styles';
import { useJustStart, useServices, useTabs } from '@ui-states';

type PendingConfirm = 'restart' | 'stop' | null;

export function Home() {
  const { services, startAll, stopAll, restartAll } = useServices();
  const { current } = useTabs();
  const justStart = useJustStart();
  const [pending, setPending] = useState<PendingConfirm>(null);

  const empty = services.length === 0;

  const running = services.filter((s) => s.status === 'running').length;
  const stopped = services.filter((s) => s.status === 'stopped').length;
  const crashed = services.filter((s) => s.status === 'crashed').length;
  const startingCount = services.filter((s) => s.status === 'starting').length;
  const stoppingCount = services.filter((s) => s.status === 'stopping').length;
  const inFlight = startingCount > 0 || stoppingCount > 0;

  useInput(
    (input) => {
      if (empty) return;
      // Uppercase = act on every service. `S` is idempotent (start() guards
      // running/starting/stopping in service-process.ts) so it fires
      // immediately. `R` and `X` have full-fleet blast radius, so they
      // require a 2s double-tap to confirm.
      if (input === 'J') {
        setPending(null);
        justStart.start();
      } else if (input === 'S') {
        setPending(null);
        startAll();
      } else if (input === 'X') {
        if (pending === 'stop') {
          setPending(null);
          void stopAll();
        } else {
          setPending('stop');
        }
      } else if (input === 'R') {
        if (pending === 'restart') {
          setPending(null);
          void restartAll();
        } else {
          setPending('restart');
        }
      }
    },
    { isActive: current === 'home' },
  );

  useEffect(() => {
    if (!pending) return;
    const t = setTimeout(() => setPending(null), 2000);
    return () => clearTimeout(t);
  }, [pending]);

  if (empty) {
    return (
      <Box flexDirection="column">
        <Text color={colors.text}>no services configured</Text>
        <Text color={colors.textDim}>
          edit src/core/data/services.config.ts to add one
        </Text>
      </Box>
    );
  }

  return (
    <Box flexDirection="column">
      <Text color={colors.text}>
        {services.length} services ·{' '}
        <Text color={colors.success}>{running} running</Text> ·{' '}
        <Text color={colors.textDim}>{stopped} stopped</Text>
        {crashed > 0 && (
          <>
            {' · '}
            <Text color={colors.danger}>{crashed} crashed</Text>
          </>
        )}
      </Text>

      <Box marginTop={1} flexDirection="column">
        <ControlRow keyHint="J" label="just start all — system + app + editor" />
        <ControlRow keyHint="S" label="start all (app only)" />
        <ControlRow keyHint="X" label="stop all" />
        <ControlRow keyHint="R" label="restart all" />
      </Box>

      {justStart.phase !== 'idle' && (
        <Box marginTop={1}>
          <Text
            color={
              justStart.phase === 'aborted'
                ? colors.danger
                : justStart.phase === 'done'
                  ? colors.success
                  : colors.accent
            }
          >
            {justStart.running ? '◐ ' : ''}
            {justStart.detail}
          </Text>
        </Box>
      )}

      <Box marginTop={1} flexDirection="column">
        <Text color={colors.textDim}>
          hold Shift + letter to act on every service
        </Text>
        <Text color={colors.textDim}>
          Tab/Shift+Tab to switch tabs · q to quit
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

      {inFlight && (
        <Box marginTop={1}>
          <Text color={colors.accent}>
            {startingCount > 0 && `${startingCount} starting`}
            {startingCount > 0 && stoppingCount > 0 && ' · '}
            {stoppingCount > 0 && `${stoppingCount} stopping`}
          </Text>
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
