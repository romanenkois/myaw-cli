import type { ServiceStatus } from '@services';
import { colors } from './colors';
import type { ColorToken } from './colors';

/**
 * Single source of truth for status presentation across the UI.
 *
 * Each glyph is intentionally distinct so that the user can tell every state
 * apart at a glance — in particular `idle` (never started) and `exited`
 * (clean stop / exit code 0) used to share a glyph, which made a stopped
 * service indistinguishable from one that had never run.
 */
export const STATUS_GLYPH: Record<ServiceStatus, string> = {
  idle: '◌',
  starting: '◐',
  running: '●',
  stopping: '◑',
  exited: '□',
  // Filled square: operator-initiated stop, distinct from the hollow square
  // used for a clean self-exit. Reads as "we shut this down on purpose".
  stopped: '■',
  crashed: '✕',
};

export const STATUS_COLOR: Record<ServiceStatus, ColorToken> = {
  idle: colors.textDim,
  starting: colors.warning,
  running: colors.success,
  stopping: colors.warning,
  exited: colors.textDim,
  stopped: colors.textDim,
  crashed: colors.danger,
};

/**
 * Human-readable label for each status. A hook for future i18n / fancier
 * labels — for now just mirrors the status union.
 */
export const STATUS_LABEL: Record<ServiceStatus, string> = {
  idle: 'idle',
  starting: 'starting',
  running: 'running',
  stopping: 'stopping',
  exited: 'exited',
  stopped: 'stopped',
  crashed: 'crashed',
};

/**
 * Statuses representing a live, in-flight process — i.e. anything that is
 * worth ticking the uptime clock for or counting as "currently doing work".
 */
export const ACTIVE_STATUSES: ReadonlySet<ServiceStatus> =
  new Set<ServiceStatus>(['starting', 'running', 'stopping']);

export function isActiveStatus(s: ServiceStatus): boolean {
  return ACTIVE_STATUSES.has(s);
}
