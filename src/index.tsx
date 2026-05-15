import { render } from 'ink';
import { App } from './App';
import { serviceManager } from '@services';
import { servicesConfig } from '@data';
import { registerUnmount, shutdown } from './shutdown';

const instance = render(<App />);
registerUnmount(() => instance.unmount());

for (const cfg of servicesConfig) {
  if (cfg.autoStart) serviceManager.start(cfg.name);
}

process.on('SIGINT', () => void shutdown(0));
process.on('SIGTERM', () => void shutdown(0));
