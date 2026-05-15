import { useEffect, useState } from 'react';
import { Box, Text, useApp, useInput } from 'ink';
import { colors } from '@styles';
import { useServices } from '@ui-states';

export function Footer() {
  const { exit } = useApp();
  const { stopAll } = useServices();
  const [confirmExit, setConfirmExit] = useState(false);
  const [stopping, setStopping] = useState(false);

  useInput((_input, key) => {
    if (!key.escape || stopping) return;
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
          <> to exit press Escape twice</>
        )}
      </Text>
    </Box>
  );
}
