import { resolve } from 'node:path';
import { localPathToRoot } from './services.config';

/**
 * A host `systemd` unit the CLI can start/stop/restart on the developer's
 * behalf (mongod, redis, nginx, …). These are *shared infrastructure*: the
 * CLI never auto-stops them on quit — only explicit operator action does.
 *
 * `unit` is the systemd unit name passed verbatim to `systemctl` and is the
 * allowlist key — privileged actions reject any unit not present in
 * `systemServicesConfig`, so a compromised UI can't ask sudo to touch an
 * arbitrary unit.
 */
export interface SystemServiceConfig {
  /** Display name in the Statuses page. */
  name: string;
  /** systemd unit name, e.g. `mongod`, `redis-server`, `nginx`. */
  unit: string;
  description?: string;
  /**
   * When true, "Just start all" aborts the whole sequence if this unit fails
   * to reach `active` — app services and VS Code are not launched. Use for
   * units the app genuinely can't run without (DB, cache).
   */
  required?: boolean;
}

export const systemServicesConfig: SystemServiceConfig[] = [
  {
    name: 'MongoDB',
    unit: 'mongod',
    description: 'primary datastore',
    required: true,
  },
  {
    name: 'Redis',
    // Debian/Ubuntu package the unit as `redis-server`; other distros use
    // `redis`. Adjust to match `systemctl list-unit-files | grep redis`.
    unit: 'redis-server',
    description: 'cache / pubsub',
    required: true,
  },
  {
    name: 'Nginx',
    unit: 'nginx',
    description: 'reverse proxy (optional for local dev)',
    required: false,
  },
];

/**
 * Settings introduced this cycle. Kept as plain exports (matching
 * `services.config.ts`) rather than a config object so call sites can
 * tree-shake and tsc can prove the types.
 */

// Absolute path to the VS Code multi-root workspace, resolved against the
// shared workspace root (the parent dir holding every per-service repo).
export const vsCodeWorkspacePath: string = resolve(
  localPathToRoot,
  'myaw.code-workspace',
);

// Whether "Just start all" opens VS Code after the services are up. Off by
// default — opt in by flipping this (a teammate on a headless box doesn't
// want an editor spawned).
export const openVsCode = false;

// Optional hard override for the terminal emulator used by "open Claude in a
// new terminal". When null, the launcher auto-detects ($TERMINAL →
// x-terminal-emulator → probe list). Set to an absolute binary path to pin it.
export const terminalCommand: string | null = null;
