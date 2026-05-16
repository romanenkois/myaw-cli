import { serviceManager, sudoSession } from '@services';

let shuttingDown = false;
let unmountFn: (() => void) | null = null;

export function registerUnmount(fn: () => void) {
  unmountFn = fn;
}

export async function shutdown(code = 0): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  try {
    // Only spawned app children are stopped. Host system services
    // (mongod/redis/nginx) are shared infrastructure — never auto-stopped.
    await serviceManager.stopAll();
  } finally {
    // Wipe the cached sudo password from memory on the way out.
    sudoSession.clear();
    unmountFn?.();
    unmountFn = null;
    process.exit(code);
  }
}
