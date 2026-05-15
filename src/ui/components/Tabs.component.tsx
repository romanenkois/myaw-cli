import { Box, Text, useInput } from 'ink';
import { colors } from '@styles';
import { TABS, useTabs } from '@ui-states';

export function Tabs() {
  const { current, next, prev } = useTabs();

  // Tab/Shift+Tab only — arrow keys are reserved for the active page
  // (Statuses row select, LogView scroll, etc.) so they don't fight us.
  useInput((_input, key) => {
    if (!key.tab) return;
    if (key.shift) prev();
    else next();
  });

  return (
    <Box>
      {TABS.map((tab, i) => {
        const active = tab === current;
        return (
          <Box key={tab} marginRight={i < TABS.length - 1 ? 1 : 0}>
            <Text
              color={active ? colors.bg : colors.textDim}
              backgroundColor={active ? colors.primary : undefined}
              bold={active}
            >
              {` ${tab} `}
            </Text>
          </Box>
        );
      })}
    </Box>
  );
}
