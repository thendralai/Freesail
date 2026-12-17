// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview A basic Freesail agent
 *
 * Connects to the gateway through Freesail's agent runtime, which claims each
 * client session that connects and makes a BasicAgent for it. Settings come
 * from the environment, or from .env in this folder (see .env.example).
 */

import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { FreesailAgentRuntime } from '@freesail/agent-runtime';
import { NativeLogger, configure, getConsoleSink } from '@freesail/logger';
import { BasicAgent } from './agent.js';

const envFile = fileURLToPath(new URL('../.env', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

await configure({ sinks: { console: getConsoleSink() }, loggers: [{ category: [], sinks: ['console'], level: 'info' }] });
const logger = new NativeLogger('basic-agent');

/** The chat model: Claude (default), OpenAI or Gemini, by LLM_PROVIDER. */
async function chatModel(): Promise<BaseChatModel> {
  const provider = (process.env['LLM_PROVIDER'] ?? 'claude').toLowerCase();
  const need = (key: string): string => {
    const value = process.env[key];
    if (!value) {
      logger.fatal(`${key} is needed for LLM_PROVIDER=${provider} (see .env.example)`);
      process.exit(1);
    }
    return value;
  };
  if (provider === 'openai') {
    const { ChatOpenAI } = await import('@langchain/openai');
    return new ChatOpenAI({ apiKey: need('OPENAI_API_KEY'), model: process.env['OPENAI_MODEL'] ?? 'gpt-4o', streaming: true });
  }
  if (provider === 'gemini') {
    const { ChatGoogleGenerativeAI } = await import('@langchain/google-genai');
    return new ChatGoogleGenerativeAI({ apiKey: need('GOOGLE_API_KEY'), model: process.env['GEMINI_MODEL'] ?? 'gemini-2.5-pro' });
  }
  const { ChatAnthropic } = await import('@langchain/anthropic');
  return new ChatAnthropic({
    anthropicApiKey: need('ANTHROPIC_API_KEY'),
    model: process.env['CLAUDE_MODEL'] ?? 'claude-sonnet-5-5',
    maxTokens: 16000,
    streaming: true,
  });
}

const model = await chatModel();
const instructionsFile = process.env['AGENT_INSTRUCTIONS_FILE'];
let instructions: string | undefined;
if (instructionsFile) {
  try {
    instructions = readFileSync(instructionsFile, 'utf8');
  } catch (err) {
    logger.fatal(`Cannot read AGENT_INSTRUCTIONS_FILE ${instructionsFile}: ${String(err)}`);
    process.exit(1);
  }
}
const gatewayUrl = `http://localhost:${process.env['MCP_PORT'] ?? '3000'}/mcp`;

const runtime: FreesailAgentRuntime = new FreesailAgentRuntime({
  gatewayUrl,
  clientInfo: { name: 'freesail-basic-agent', version: '0.10.0' },
  agentFactory: (sessionId, session) => new BasicAgent(sessionId, { session, model, runtime, ...(instructions ? { instructions } : {}) }),
});

logger.info(`Connecting to the gateway at ${gatewayUrl}`);
await runtime.start();
logger.info('Connected: waiting for clients');

const stop = async () => {
  try { await runtime.stop(); } catch { /* already stopped */ }
  process.exit(0);
};
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());
