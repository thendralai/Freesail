// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * Rules: @freesail/xr is platform-neutral (no three.js, IWSDK or DOM
 * frameworks), and reaches outside itself only for the protocol in
 * @freesail/core and the conversation in @freesail/voice. Core never depends
 * on it, so 2D apps never load it.
 */
import { describe, it, expect } from 'vitest';

// Reads every source file: slow on a slow drive, so it gets more than vitest's 5 s.
const SLOW_IO = 60_000;
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const srcDir = dirname(fileURLToPath(import.meta.url));
const coreDir = resolve(srcDir, '../../core');

/** Every module specifier a file imports or re-exports. */
function specifiers(code: string): string[] {
  return [...code.matchAll(/^\s*(?:import|export)\s[^;]*?from\s+['"]([^'"]+)['"]|^\s*import\s+['"]([^'"]+)['"]/gm)].map((m) => m[1] ?? m[2]!);
}

describe('@freesail/xr isolation', () => {
  it('imports nothing but itself, @freesail/core and @freesail/voice', () => {
    for (const name of readdirSync(srcDir).filter((n) => n.endsWith('.ts') && !n.endsWith('.test.ts'))) {
      for (const spec of specifiers(readFileSync(join(srcDir, name), 'utf8'))) {
        expect(spec.startsWith('./') || spec === '@freesail/core' || spec === '@freesail/voice', `${name} imports ${spec}`).toBe(true);
      }
    }
  }, SLOW_IO);

  it('core never depends on @freesail/xr', () => {
    const pkg = JSON.parse(readFileSync(join(coreDir, 'package.json'), 'utf8'));
    const deps = { ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies };
    expect(Object.keys(deps)).not.toContain('@freesail/xr');
    expect(pkg.exports['./spatial']).toBeUndefined();
    for (const name of readdirSync(join(coreDir, 'src')).filter((n) => n.endsWith('.ts'))) {
      for (const spec of specifiers(readFileSync(join(coreDir, 'src', name), 'utf8'))) {
        expect(spec.startsWith('@freesail/xr') || spec.startsWith('./spatial/'), `${name} imports ${spec}`).toBe(false);
      }
    }
  }, SLOW_IO);
});
