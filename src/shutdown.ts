import { serviceManager } from '@services';

let shuttingDown = false;
let unmountFn: (() => void) | null = null;

export function registerUnmount(fn: () => void) {
  unmountFn = fn;
}

export async function shutdown(code = 0): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  try {
    await serviceManager.stopAll();
  } finally {
    unmountFn?.();
    unmountFn = null;
    process.exit(code);
  }
}
