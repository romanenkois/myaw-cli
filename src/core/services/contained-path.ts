import { realpathSync } from 'node:fs';
import { resolve, sep } from 'node:path';

/**
 * Resolve `child` under `root` and refuse anything that escapes the workspace
 * root — lexically first, then via `realpath` to defeat symlink escapes.
 *
 * Falls back to the lexical result when `realpath` throws because the target
 * doesn't exist yet (services may not be cloned), since there's nothing to
 * follow in that case.
 *
 * Extracted from service-process.ts so the terminal launcher can apply the
 * same containment check before opening a shell in a service's directory.
 */
export function containedPath(root: string, child: string): string {
  const rootAbs = resolve(root);
  const target = resolve(rootAbs, child);
  if (target !== rootAbs && !target.startsWith(rootAbs + sep)) {
    throw new Error(
      `service localPath escapes workspace root: ${child} -> ${target}`,
    );
  }
  try {
    const rootReal = realpathSync(rootAbs);
    const targetReal = realpathSync(target);
    if (targetReal !== rootReal && !targetReal.startsWith(rootReal + sep)) {
      throw new Error(
        `service localPath escapes workspace root via symlink: ${child} -> ${targetReal}`,
      );
    }
    return targetReal;
  } catch (err) {
    if (err instanceof Error && err.message.includes('escapes workspace')) {
      throw err;
    }
    // realpath failed (ENOENT etc.) — accept the lexically-validated target.
    return target;
  }
}
