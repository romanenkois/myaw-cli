import { Box, Text, useWindowSize } from 'ink';

import { Home, Statuses, Consoles } from '@pages';
import { Header, Tabs, Footer } from '@components';
import { colors } from '@styles';
import {
  TabsProvider,
  ServicesProvider,
  SelectedServiceProvider,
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
      <SelectedServiceProvider>
        <TabsProvider>
          <AppShell />
        </TabsProvider>
      </SelectedServiceProvider>
    </ServicesProvider>
  );
}

function AppShell() {
  const { rows, columns } = useWindowSize();
  const { current } = useTabs();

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
        <Page />
      </Box>
      <Footer />
    </Box>
  );
}
