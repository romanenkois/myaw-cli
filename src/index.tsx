import { render } from 'ink';
import { App } from './App';
import { serviceManager } from '@services';
import { registerUnmount, shutdown } from './shutdown';

const instance = render(<App />);
registerUnmount(() => instance.unmount());

serviceManager.autoStart();

process.on('SIGINT', () => void shutdown(0));
process.on('SIGTERM', () => void shutdown(0));
