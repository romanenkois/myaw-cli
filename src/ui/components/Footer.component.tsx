import { useEffect, useState } from 'react';
import { Box, Text, useApp, useInput } from 'ink';
import { colors } from '@styles';
import { useServices } from '@ui-states';

export function Footer() {
  const { exit } = useApp();
  const { stopAll } = useServices();
  const [confirmExit, setConfirmExit] = useState(false);
  const [stopping, setStopping] = useState(false);

  useInput((input, key) => {
    if (stopping) return;
    // `q` quits immediately (no confirm) since it's an explicit, unambiguous
    // key. Escape requires a second tap because it's easy to hit by reflex.
    if (input === 'q' || (key.ctrl && input === 'q')) {
      setStopping(true);
      void stopAll().finally(() => exit());
      return;
    }
    if (!key.escape) return;
    if (confirmExit) {
      setStopping(true);
      void stopAll().finally(() => exit());
    } else {
      setConfirmExit(true);
    }
  });

  useEffect(() => {
    if (!confirmExit || stopping) return;
    const timer = setTimeout(() => setConfirmExit(false), 2000);
    return () => clearTimeout(timer);
  }, [confirmExit, stopping]);

  return (
    <Box justifyContent="flex-end">
      <Text color={stopping || confirmExit ? colors.text : colors.textDim}>
        {stopping ? (
          <>stopping services…</>
        ) : confirmExit ? (
          <>
            {' '}
            to exit press Escape <Text underline>again</Text>
          </>
        ) : (
          <> press q (or Escape twice) to exit</>
        )}
      </Text>
    </Box>
  );
}
