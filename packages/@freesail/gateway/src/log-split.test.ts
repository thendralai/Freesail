// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect } from 'vitest';
import { logSplitFiles } from './log-split.js';

describe('logSplitFiles', () => {
  it('splits the client-surface traffic into a file beside the main log by default', () => {
    expect(logSplitFiles('/var/log/gateway.log')).toEqual({ 'session.client-surface': '/var/log/gateway.client-surface.log' });
  });

  it('takes other subsystems and named files, or none', () => {
    expect(logSplitFiles('logs/gw.log', ['express', 'session.agent-surface=/tmp/agent.log'])).toEqual({
      express: 'logs/gw.express.log',
      'session.agent-surface': '/tmp/agent.log',
    });
    expect(logSplitFiles('logs/gw.log', ['none'])).toEqual({});
    expect(logSplitFiles(undefined)).toEqual({});
  });
});
