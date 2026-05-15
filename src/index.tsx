import { render } from 'ink';
import { App } from './App';
import { serviceManager } from '@services';
import { servicesConfig } from '@data';

const instance = render(<App />);

for (const cfg of servicesConfig) {
  if (cfg.autoStart) serviceManager.start(cfg.name);
}

let shuttingDown = false;
async function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  try {
    await serviceManager.stopAll();
  } finally {
    instance.unmount();
    process.exit(code);
  }
}

process.on('SIGINT', () => void shutdown(0));
process.on('SIGTERM', () => void shutdown(0));
