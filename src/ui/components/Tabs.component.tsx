import { Box, Text, useInput, useStdout } from 'ink';
import { colors } from '@styles';
import { TABS, useTabs, type Tab } from '@ui-states';

const GLYPH = '▸';
const GLYPH_WIDTH = 1;
const PAD_WIDTH = 2; // one space on each side of the label text

function truncate(label: string, maxLen: number): string {
  if (label.length <= maxLen) return label;
  return label.slice(0, Math.max(0, maxLen - 1)) + '…';
}

export function Tabs() {
  const { current, next, prev, jumpTo } = useTabs();
  const { stdout } = useStdout();
  const columns = stdout?.columns ?? 80;

  const perTabOverhead = GLYPH_WIDTH + PAD_WIDTH + 1; // glyph + padding + 1 margin
  const labelBudget = Math.floor(
    (columns - perTabOverhead * TABS.length) / TABS.length,
  );

  useInput((_input, key) => {
    if (key.tab) {
      if (key.shift) prev();
      else next();
      return;
    }
    if (key.meta) {
      const index = parseInt(_input, 10) - 1;
      if (index >= 0 && index < TABS.length) jumpTo(TABS[index] as Tab);
    }
  });

  return (
    <Box>
      {TABS.map((tab, i) => {
        const active = tab === current;
        const rawLabel = labelBudget < tab.length ? truncate(tab, labelBudget) : tab;
        const label = active
          ? `${GLYPH} ${rawLabel} `
          : `${' '.repeat(GLYPH_WIDTH)} ${rawLabel} `;

        return (
          <Box key={tab} marginRight={i < TABS.length - 1 ? 1 : 0}>
            <Text
              color={active ? colors.bg : colors.textDim}
              backgroundColor={active ? colors.primary : undefined}
              bold={active}
            >
              {label}
            </Text>
          </Box>
        );
      })}
    </Box>
  );
}
