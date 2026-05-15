import { useEffect, useRef, useState } from 'react';
import {
  Box,
  measureElement,
  Text,
  useInput,
  useWindowSize,
  type DOMElement,
} from 'ink';
import { colors, STATUS_COLOR } from '@styles';
import { LogView } from '@components';
import { useSelectedService, useServices, useTabs } from '@ui-states';

// Per-tab width: ' ● ' (3) + name + trailing space (1) + marginRight (1).
const TAB_PADDING = 5;
const MORE_LABEL_PADDING = 4; // ' +N ' worst-case budget; we render '+N more'

function tabWidth(name: string): number {
  return name.length + TAB_PADDING;
}

interface TabWindow {
  start: number;
  end: number; // exclusive
  hiddenBefore: number;
  hiddenAfter: number;
}

// Choose a contiguous slice of `services` containing `active` whose summed
// rendered widths fit in `budget`. Reserve room for a "+N more" tail (and a
// leading "+N more" head if we have to drop earlier tabs) so the indicator
// itself never overflows.
function chooseTabWindow(
  names: string[],
  active: number,
  budget: number,
): TabWindow {
  const n = names.length;
  if (n === 0) return { start: 0, end: 0, hiddenBefore: 0, hiddenAfter: 0 };

  // Start with just the active tab; grow outward.
  let start = active;
  let end = active + 1;
  let used = tabWidth(names[active] ?? '');

  // Helper: indicator widths depending on what's hidden.
  const moreWidth = (count: number) =>
    count > 0 ? `+${count} more`.length + MORE_LABEL_PADDING : 0;

  // Try to extend outward, preferring to keep older tabs (lower indices)
  // visible first, then newer; centered-ish on active.
  let left = active - 1;
  let right = active + 1;
  let grew = true;
  while (grew) {
    grew = false;
    const hiddenBefore = left + 1;
    const hiddenAfter = n - end;

    // Try right first (newer tabs after the active one).
    if (right < n) {
      const w = tabWidth(names[right] ?? '');
      const nextHiddenAfter = n - (right + 1);
      const nextReserved = moreWidth(hiddenBefore) + moreWidth(nextHiddenAfter);
      if (used + w + nextReserved <= budget) {
        used += w;
        end = right + 1;
        right += 1;
        grew = true;
        continue;
      }
    }
    if (left >= 0) {
      const w = tabWidth(names[left] ?? '');
      const nextHiddenBefore = left;
      const nextReserved = moreWidth(nextHiddenBefore) + moreWidth(hiddenAfter);
      if (used + w + nextReserved <= budget) {
        used += w;
        start = left;
        left -= 1;
        grew = true;
      }
    }
  }

  return {
    start,
    end,
    hiddenBefore: start,
    hiddenAfter: n - end,
  };
}

export function Consoles() {
  const { services, start, stop, restart } = useServices();
  const { current } = useTabs();
  const { rows, columns } = useWindowSize();
  const { selectedIndex: active, setSelectedIndex: setActive } =
    useSelectedService();

  const logBoxRef = useRef<DOMElement | null>(null);
  const [viewportHeight, setViewportHeight] = useState(3);

  // Approach A: let Ink's flexbox size the LogView container and read its
  // measured height back via measureElement. The deps below don't appear in
  // the body — they exist so the effect re-runs when terminal dimensions or
  // the tab-row layout change (both alter the chrome height, hence the
  // available height for the log viewport).
  // biome-ignore lint/correctness/useExhaustiveDependencies: layout-triggers
  useEffect(() => {
    if (!logBoxRef.current) return;
    const { height } = measureElement(logBoxRef.current);
    const next = Math.max(3, height);
    setViewportHeight((prev) => (prev === next ? prev : next));
  }, [rows, columns, services.length]);

  useInput(
    (input, _key) => {
      if (services.length === 0) return;
      if (input === '[')
        setActive((active - 1 + services.length) % services.length);
      else if (input === ']') setActive((active + 1) % services.length);
      else if (/^[1-9]$/.test(input)) {
        const idx = parseInt(input, 10) - 1;
        if (idx < services.length) setActive(idx);
      } else if (input === 'r') {
        const svc = services[active];
        if (!svc) return;
        if (svc.status === 'stopping') return;
        void restart(svc.name);
      } else if (input === 's') {
        const svc = services[active];
        if (!svc) return;
        if (svc.status === 'stopping') return;
        if (svc.status === 'running' || svc.status === 'starting')
          void stop(svc.name);
        else start(svc.name);
      }
    },
    { isActive: current === 'consoles' },
  );

  if (services.length === 0) {
    return <Text color={colors.textDim}>no services configured</Text>;
  }

  const activeSvc = services[active]!;

  const separatorWidth = Math.max(0, columns - 2);
  const tabBudget = Math.max(0, columns - 4);
  const tabWindow = chooseTabWindow(
    services.map((s) => s.name),
    active,
    tabBudget,
  );

  return (
    <Box flexDirection="column" width="100%" flexGrow={1}>
      <Box>
        {tabWindow.hiddenBefore > 0 && (
          <Box marginRight={1}>
            <Text
              color={colors.textDim}
            >{`+${tabWindow.hiddenBefore} more`}</Text>
          </Box>
        )}
        {services.slice(tabWindow.start, tabWindow.end).map((svc, i) => {
          const idx = tabWindow.start + i;
          const isActive = idx === active;
          const dot = STATUS_COLOR[svc.status];
          const bg = isActive ? colors.primary : undefined;
          const fg = isActive ? colors.bg : colors.text;
          return (
            <Box key={svc.name} marginRight={1}>
              <Text color={isActive ? colors.bg : dot} backgroundColor={bg}>
                {' ● '}
              </Text>
              <Text color={fg} backgroundColor={bg} bold={isActive}>
                {`${svc.name} `}
              </Text>
            </Box>
          );
        })}
        {tabWindow.hiddenAfter > 0 && (
          <Box>
            <Text
              color={colors.textDim}
            >{`+${tabWindow.hiddenAfter} more`}</Text>
          </Box>
        )}
      </Box>
      <Box>
        <Text color={colors.border}>{'─'.repeat(separatorWidth)}</Text>
      </Box>
      <Box ref={logBoxRef} flexGrow={1}>
        <LogView
          serviceName={activeSvc.name}
          height={viewportHeight}
          active={current === 'consoles'}
        />
      </Box>
      <Box flexDirection="column">
        <Text color={colors.textDim}>
          [/] switch · 1-9 jump · s start/stop · r restart
        </Text>
        <Text color={colors.textDim}>
          c clear · ↑↓ PgUp/PgDn scroll · G bottom
        </Text>
      </Box>
    </Box>
  );
}
