// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * Link the `freesail` command once its package is built (`npm run build` runs
 * this after build:cli). npm links a workspace's bin at install time only if
 * the file is there, so on a fresh clone the catalogs' builds, which call
 * `freesail prepare catalog`, would find no command.
 */
const fs = require('fs');
const path = require('path');

const cli = path.resolve(__dirname, '../packages/freesail/dist/cli.js');
const bin = path.resolve(__dirname, '../node_modules/.bin/freesail');
if (!fs.existsSync(cli)) {
  console.error(`link-cli: ${cli} is not built yet (run build:cli first)`);
  process.exit(1);
}
fs.chmodSync(cli, 0o755);
fs.mkdirSync(path.dirname(bin), { recursive: true });
try { fs.unlinkSync(bin); } catch { /* not there yet */ }
fs.symlinkSync(path.relative(path.dirname(bin), cli), bin);
console.log('✅ Linked the freesail command');
