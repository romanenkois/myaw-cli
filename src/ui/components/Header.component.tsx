import { Box, Text, useWindowSize } from 'ink';
import { colors } from '@styles';

const LOGO = `    ▄▄▄▄            ▄▄▄▄
    ████            ████
████    ████    ████    ████
▀▀▀▀    ▀▀▀▀    ▀▀▀▀    ▀▀▀▀
    `;

export function Header() {
  const { columns } = useWindowSize();
  const wide = columns >= 60;

  return (
    <Box>
      {wide && (
        <Box marginRight={2}>
          <Text color={colors.primary}>{LOGO}</Text>
        </Box>
      )}
      <Box>
        <Text bold color={colors.text}>
          myaw chat cli
        </Text>
      </Box>
    </Box>
  );
}
