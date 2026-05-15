import { useEffect, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { colors } from '@styles';
import { useServices } from '@ui-states';
import { shutdown } from '../../shutdown';

export function Footer() {
  const { services } = useServices();
  const [confirmExit, setConfirmExit] = useState(false);
  const stopping = services.some((s) => s.status === 'stopping');

  useInput((input, key) => {
    if (stopping) return;
    // `q` quits immediately (no confirm) since it's an explicit, unambiguous
    // key. Escape requires a second tap because it's easy to hit by reflex.
    if (input === 'q' || (key.ctrl && input === 'q')) {
      void shutdown(0);
      return;
    }
    if (!key.escape) return;
    if (confirmExit) {
      void shutdown(0);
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
