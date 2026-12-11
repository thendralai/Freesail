// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * Busy subsystems written to their own log files, so the main log stays
 * readable. By default, with a log file, the traffic to the client's own
 * surfaces (`session.client-surface`: the chat mirror, the assistant) goes to
 * `<log>.client-surface<ext>` beside it, and not to the main log or the console.
 */

import { basename, dirname, extname, join } from 'node:path';

/** Subsystems split off by default when there is a log file. */
export const DEFAULT_LOG_SPLITS = ['session.client-surface'] as const;

/**
 * Each split subsystem's file: the one given (`subsystem=file`), or the main
 * log's name with the subsystem's last part added. `none` splits nothing.
 * Without a main log file there is nothing to split from.
 */
export function logSplitFiles(logFile: string | undefined, splits: readonly string[] = DEFAULT_LOG_SPLITS): Record<string, string> {
  if (!logFile || splits.includes('none')) return {};
  const ext = extname(logFile);
  const stem = basename(logFile, ext);
  const files: Record<string, string> = {};
  for (const split of splits) {
    const [subsystem, file] = split.split('=', 2) as [string, string | undefined];
    if (!subsystem) continue;
    const part = subsystem.split('.').pop()!;
    files[subsystem] = file || join(dirname(logFile), `${stem}.${part}${ext || '.log'}`);
  }
  return files;
}
