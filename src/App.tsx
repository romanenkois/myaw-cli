import { useState } from 'react';
import { Box, Text, useInput, useWindowSize } from 'ink';

import { Home, Statuses, Consoles } from '@pages';
import { Header, Tabs, Footer, Help, PasswordPrompt } from '@components';
import { colors } from '@styles';
import {
  TabsProvider,
  ServicesProvider,
  SystemServicesProvider,
  SudoProvider,
  JustStartProvider,
  SelectedServiceProvider,
  useSudo,
  useTabs,
  type Tab,
} from '@ui-states';

const PAGES: { [K in Tab]: () => React.ReactElement } = {
  home: Home,
  statuses: Statuses,
  consoles: Consoles,
} as const;

export function App() {
  return (
    <ServicesProvider>
      <SystemServicesProvider>
        <SudoProvider>
          <JustStartProvider>
            <SelectedServiceProvider>
              <TabsProvider>
                <AppShell />
              </TabsProvider>
            </SelectedServiceProvider>
          </JustStartProvider>
        </SudoProvider>
      </SystemServicesProvider>
    </ServicesProvider>
  );
}

function AppShell() {
  const { rows, columns } = useWindowSize();
  const { current } = useTabs();
  const { pending: sudoPending } = useSudo();
  const [helpOpen, setHelpOpen] = useState(false);

  // While the password modal owns the keyboard, the global ?/Esc handler
  // must stand down so typed characters don't toggle help or close it.
  useInput(
    (input, key) => {
      if (input === '?') {
        setHelpOpen((o) => !o);
      } else if (key.escape && helpOpen) {
        setHelpOpen(false);
      }
    },
    { isActive: !sudoPending },
  );

  const Page = PAGES[current];

  return (
    <Box flexDirection="column" height={rows} width={columns} padding={1}>
      <Box>
        <Header />
      </Box>
      <Box marginTop={1}>
        <Tabs />
      </Box>
      <Box>
        <Text color={colors.border}>
          {'─'.repeat(Math.max(0, columns - 2))}
        </Text>
      </Box>
      <Box flexGrow={1} marginTop={1}>
        {sudoPending ? (
          <PasswordPrompt />
        ) : helpOpen ? (
          <Help currentTab={current} onClose={() => setHelpOpen(false)} />
        ) : (
          <Page />
        )}
      </Box>
      <Footer />
    </Box>
  );
}
