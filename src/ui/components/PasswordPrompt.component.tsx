import { useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { colors } from '@styles';
import { useSudo } from '@ui-states';

/**
 * Masked sudo-password prompt. Deliberately hand-rolled (no extra input
 * dependency) so we control exactly what happens to the keystrokes: the value
 * lives only in this component's state and is handed to `submit()` (→
 * sudoSession, memory only) on Enter. Nothing is echoed or logged.
 */
export function PasswordPrompt() {
  const { submit, cancel } = useSudo();
  const [value, setValue] = useState('');

  useInput((input, key) => {
    if (key.return) {
      submit(value);
      setValue('');
      return;
    }
    if (key.escape) {
      setValue('');
      cancel();
      return;
    }
    if (key.backspace || key.delete) {
      setValue((v) => v.slice(0, -1));
      return;
    }
    // Ignore control chords; append everything else (incl. pasted runs).
    if (key.ctrl || key.meta || !input) return;
    setValue((v) => v + input);
  });

  return (
    <Box flexDirection="column" flexGrow={1}>
      <Box
        flexDirection="column"
        borderStyle="round"
        borderColor={colors.accent}
        paddingX={1}
      >
        <Text color={colors.text}>
          sudo password required to manage system services
        </Text>
        <Box marginTop={1}>
          <Text color={colors.textDim}>password: </Text>
          <Text color={colors.text}>{'•'.repeat(value.length)}</Text>
          <Text color={colors.accent}>▌</Text>
        </Box>
        <Box marginTop={1}>
          <Text color={colors.textDim}>
            Enter submit · Esc cancel · cached for this session only
          </Text>
        </Box>
      </Box>
    </Box>
  );
}
