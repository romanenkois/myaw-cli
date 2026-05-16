import { Box, Text } from 'ink';
import { colors } from '@styles';
import type { Tab } from '@ui-states';

interface Binding {
  key: string;
  desc: string;
}

const GLOBAL_BINDINGS: Binding[] = [
  { key: 'Tab / Shift+Tab', desc: 'switch tab' },
  { key: 'Alt+1 / 2 / 3', desc: 'jump to tab' },
  { key: '?', desc: 'toggle help' },
  { key: 'q / Esc', desc: 'confirm quit' },
  { key: 'Ctrl+Q', desc: 'quit immediately' },
];

const TAB_BINDINGS: Record<Tab, { label: string; bindings: Binding[] }> = {
  home: {
    label: 'home',
    bindings: [
      { key: 'J', desc: 'just start all (system + app + editor)' },
      { key: 'S', desc: 'start all (app only)' },
      { key: 'X', desc: 'stop all (confirm twice)' },
      { key: 'R', desc: 'restart all (confirm twice)' },
    ],
  },
  statuses: {
    label: 'statuses',
    bindings: [
      { key: '↑ / ↓', desc: 'select (app + system rows)' },
      { key: 'Enter', desc: 'open console' },
      { key: 's', desc: 'start / stop selected' },
      { key: 'r', desc: 'restart selected' },
      { key: 'c', desc: 'open Claude terminal here (app rows)' },
    ],
  },
  consoles: {
    label: 'consoles',
    bindings: [
      { key: '[ / ]', desc: 'prev / next service' },
      { key: '1-9', desc: 'jump to service' },
      { key: 's', desc: 'start / stop' },
      { key: 'r', desc: 'restart' },
      { key: '↑ / ↓ / PgUp / PgDn', desc: 'scroll' },
      { key: 'g g', desc: 'jump to top' },
      { key: 'G', desc: 'jump to bottom' },
      { key: 'c c', desc: 'clear logs' },
    ],
  },
};

function BindingRow({ binding }: { binding: Binding }) {
  return (
    <Box>
      <Box width={24}>
        <Text color={colors.textDim}>{binding.key}</Text>
      </Box>
      <Text color={colors.text}>{binding.desc}</Text>
    </Box>
  );
}

function Section({ label, bindings }: { label: string; bindings: Binding[] }) {
  return (
    <Box flexDirection="column" marginBottom={1}>
      <Text color={colors.primary}>{label}</Text>
      {bindings.map((b) => (
        <BindingRow key={b.key} binding={b} />
      ))}
    </Box>
  );
}

interface HelpProps {
  currentTab: Tab;
  onClose: () => void;
}

export function Help({ currentTab }: HelpProps) {
  const tabSection = TAB_BINDINGS[currentTab];

  const otherTabs = (Object.keys(TAB_BINDINGS) as Tab[]).filter(
    (t) => t !== currentTab,
  );

  return (
    <Box flexDirection="column" flexGrow={1}>
      <Text color={colors.textDim}>help — press ? or Esc to close</Text>
      <Box marginTop={1} flexDirection="column">
        <Section label={tabSection.label} bindings={tabSection.bindings} />
        {otherTabs.map((t) => {
          const s = TAB_BINDINGS[t];
          return <Section key={t} label={s.label} bindings={s.bindings} />;
        })}
        <Section label="global" bindings={GLOBAL_BINDINGS} />
      </Box>
    </Box>
  );
}
