// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Skills: know-how and tools for particular tasks, each in its own folder as a
 * `SKILL.md` (frontmatter, then instructions in Markdown). The model sees every skill's name and
 * description in the system prompt, reads a skill's instructions with `read_skill` when it needs
 * them, and calls the skill's tools, which come from a remote MCP server.
 *
 * Frontmatter (one `key: value` per line; `mcp-header` may repeat):
 *
 *   name: weather
 *   description: What it is for, in a sentence or two (the model decides from this when to read it).
 *   mcp: https://example.com/mcp                      the MCP server (Streamable HTTP) its tools come from
 *   mcp-header: X-Api-Key: ${SOME_KEY}                a request header; ${NAME} is read from the environment
 *   tools: tool_a, tool_b                             which of the server's tools to offer (all when left out)
 *   local-times: timeZone                             results name their IANA time zone in this field: UTC
 *                                                     times are shown with their local time, and dates
 *                                                     ({year, month, day}) with their weekday
 *   omit: field_a, field_b                            fields left out of results wherever they are (less
 *                                                     for the model to read, so faster replies)
 *
 * A JSON result is passed to the model compact (no indentation).
 *
 * A skill whose `${NAME}` is not set is left out (the log says which variable it needs), and so is
 * one whose server cannot be reached. Keys stay in the environment and in request headers only.
 *
 * Node only (it reads the disk): import it from `@freesail/agent-runtime/skills`. Every tool is an
 * AgentTool, so an agent binds skill tools as it binds the gateway's.
 */

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { NativeLogger } from '@freesail/logger';
import type { AgentTool } from './agent-tool.js';
import type { FreesailSessionClient } from './session-client.js';

const logger = new NativeLogger('skills');

/** A skill as written in its SKILL.md. */
export interface SkillFile {
  name: string;
  description: string;
  /** The instructions (the Markdown after the frontmatter). */
  body: string;
  mcp?: string;
  /** Header lines as written, `${NAME}` not yet filled in. */
  headers: string[];
  tools?: string[];
  localTimes?: string;
  /** Field names left out of results. */
  omit?: string[];
}

/** A tool as an MCP server lists it. */
export interface RemoteTool {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

/** Calls one of a skill's tools; returns the text of the result. */
export type CallRemote = (name: string, args: Record<string, unknown>) => Promise<string>;

/** A skill's tools for one session (they act on the session's surfaces). */
export interface SkillSession {
  tools: AgentTool[];
  /** The client brought back surfaces from last time; returns a note for the model ('' for none). */
  surfacesRestored?(surfaceIds: string[]): Promise<string>;
  /** The session ended. */
  dispose(): void;
}

/**
 * Code a skill brings beside its SKILL.md: tools made for each session, using the skill's
 * remote tools (`call`). Registered by skill name when loading (`loadSkills(dir, env, { weather: … })`).
 */
export interface SkillExtension {
  /** The names of the session tools, for the system prompt. */
  tools: string[];
  open: (call: CallRemote) => (ctx: { session: FreesailSessionClient }) => SkillSession;
}

/** The loaded skills: what the system prompt says about them, and their tools (with read_skill). */
export interface SkillSet {
  prompt: string;
  tools: AgentTool[];
  names: string[];
  /** Each skill's session tools for one session, as one. */
  openSession(ctx: { session: FreesailSessionClient }): SkillSession;
}

/** A loaded skill: its file, its remote tools and how to call them, and its code, if any. */
interface LoadedSkill {
  file: SkillFile;
  tools: RemoteTool[];
  call: CallRemote;
  extension?: SkillExtension;
}

const NO_SESSION: SkillSession = { tools: [], dispose: () => {} };

// ============================================================================
// Reading SKILL.md
// ============================================================================

/** Reads a SKILL.md: its frontmatter and its instructions. Throws if the frontmatter or a name is missing. */
export function parseSkill(text: string): SkillFile {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!match) throw new Error('no frontmatter (--- at the top)');
  const fields = new Map<string, string[]>();
  for (const line of match[1]!.split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const colon = line.indexOf(':');
    if (colon < 0) throw new Error(`cannot read frontmatter line: ${line}`);
    const key = line.slice(0, colon).trim().toLowerCase();
    let value = line.slice(colon + 1).trim();
    if (/^(["']).*\1$/.test(value)) value = value.slice(1, -1);
    fields.set(key, [...(fields.get(key) ?? []), value]);
  }
  const one = (key: string) => fields.get(key)?.at(-1);
  const name = one('name');
  if (!name || !/^[a-z0-9][a-z0-9_-]*$/.test(name)) throw new Error('needs a name (lower case, digits, - or _)');
  const list = (key: string) => one(key)?.split(',').map((t) => t.trim()).filter(Boolean);
  const tools = list('tools');
  const omit = list('omit');
  return {
    name,
    description: one('description') ?? '',
    body: match[2]!.trim(),
    ...(one('mcp') ? { mcp: one('mcp')! } : {}),
    headers: fields.get('mcp-header') ?? [],
    ...(tools?.length ? { tools } : {}),
    ...(one('local-times') ? { localTimes: one('local-times')! } : {}),
    ...(omit?.length ? { omit } : {}),
  };
}

/** The skill's headers with `${NAME}` filled from `env`, or the names that are not set. */
export function resolveHeaders(lines: string[], env: Record<string, string | undefined>): { headers: Record<string, string> } | { missing: string[] } {
  const missing: string[] = [];
  const headers: Record<string, string> = {};
  for (const line of lines) {
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const value = line.slice(colon + 1).trim().replace(/\$\{([A-Z0-9_]+)\}/gi, (_, name: string) => {
      const v = env[name];
      if (!v) missing.push(name);
      return v ?? '';
    });
    headers[line.slice(0, colon).trim()] = value;
  }
  return missing.length ? { missing } : { headers };
}

// ============================================================================
// Tools from the server
// ============================================================================

/** The schema with every `$ref` to its `$defs` written out (the schema converter does not follow refs). */
export function inlineRefs(schema: Record<string, unknown>): Record<string, unknown> {
  const defs = (schema['$defs'] ?? schema['definitions'] ?? {}) as Record<string, Record<string, unknown>>;
  const walk = (node: unknown, seen: string[]): unknown => {
    if (Array.isArray(node)) return node.map((n) => walk(n, seen));
    if (!node || typeof node !== 'object') return node;
    const obj = node as Record<string, unknown>;
    const ref = obj['$ref'];
    if (typeof ref === 'string') {
      const name = ref.replace(/^#\/(\$defs|definitions)\//, '');
      const target = defs[name];
      // A ref that loops back (a type holding itself) stops as a plain object.
      if (!target || seen.includes(name)) return { type: 'object', ...(obj['description'] ? { description: obj['description'] } : {}) };
      const { $ref: _, ...rest } = obj;
      return walk({ ...target, ...rest }, [...seen, name]);
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) if (k !== '$defs' && k !== 'definitions') out[k] = walk(v, seen);
    return out;
  };
  return walk(schema, []) as Record<string, unknown>;
}

/** A skill tool's description: what the server says first (its opening sentences), then where its instructions are. */
export function skillToolDescription(skill: string, serverDescription: string | undefined): string {
  const first = (serverDescription ?? '').split(/\r?\n/)[0]!.trim();
  const short = first.length > 400 ? `${first.slice(0, first.lastIndexOf(' ', 400))}…` : first;
  return `${short ? `${short} ` : ''}Part of the "${skill}" skill: read it with read_skill before your first call.`;
}

// ============================================================================
// Local times
// ============================================================================

const UTC_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?Z$/;

/** A UTC time as the place's local date and time, e.g. "Fri 13 Nov, 7:14 AM". */
export function localTime(iso: string, timeZone: string): string {
  const d = new Date(iso);
  const day = new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short', day: 'numeric', month: 'short' }).format(d);
  const time = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' }).format(d);
  return `${day.replace(/,/g, '')}, ${time}`;
}

/** The weekday of a calendar date, e.g. "Friday". */
function weekday(year: number, month: number, day: number): string {
  return new Intl.DateTimeFormat('en-GB', { weekday: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(year, month - 1, day)));
}

/**
 * A tool's result as the model is given it. A JSON result loses the `omit` fields (wherever they
 * are) and is written compact. With `localTimes`, the field naming the place's IANA time zone,
 * each UTC time gets " (local: Fri 13 Nov, 7:14 AM)" and each date ({year, month, day}) a
 * `weekday`. Text that isn't JSON is unchanged.
 */
export function shapeResult(text: string, options: { localTimes?: string; omit?: string[] }): string {
  let data: unknown;
  try { data = JSON.parse(text); } catch { return text; }
  let timeZone = options.localTimes && data && typeof data === 'object' ? (data as Record<string, unknown>)[options.localTimes] : undefined;
  if (typeof timeZone === 'string') {
    try { new Intl.DateTimeFormat('en', { timeZone }); } catch { timeZone = undefined; }
  }
  const zone = typeof timeZone === 'string' ? timeZone : undefined;
  const omit = new Set(options.omit ?? []);
  const walk = (node: unknown): unknown => {
    if (typeof node === 'string') return zone && UTC_TIME.test(node) ? `${node} (local: ${localTime(node, zone)})` : node;
    if (Array.isArray(node)) return node.map(walk);
    if (!node || typeof node !== 'object') return node;
    const obj = node as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) if (!omit.has(k)) out[k] = walk(v);
    const { year, month, day } = obj;
    if (zone && typeof year === 'number' && typeof month === 'number' && typeof day === 'number' && year > 0 && month > 0 && day > 0 && !('hours' in obj)) {
      out['weekday'] = weekday(year, month, day);
    }
    return out;
  };
  return JSON.stringify(walk(data));
}

// ============================================================================
// The skill set
// ============================================================================

/** What the system prompt says about the skills. */
export function skillsPrompt(skills: Array<{ file: SkillFile; tools: string[] }>): string {
  if (skills.length === 0) return '';
  const lines = skills.map(({ file, tools }) => `- ${file.name}: ${file.description}${tools.length ? ` (tools: ${tools.join(', ')})` : ''}`);
  return [
    '## Skills',
    'Skills give you know-how and tools for particular tasks. When a request needs one, read it with read_skill first ' +
      '(once in a conversation is enough), then follow it. Do not guess what a skill\'s tools would return.',
    ...lines,
  ].join('\n');
}

/** Builds the skill set from skills and their tools: the prompt, read_skill and each tool. */
export function buildSkillSet(skills: LoadedSkill[]): SkillSet {
  if (skills.length === 0) return { prompt: '', tools: [], names: [], openSession: () => NO_SESSION };
  const names = skills.map((s) => s.file.name);
  const readSkill: AgentTool = {
    name: 'read_skill',
    description: 'Read a skill\'s instructions (see Skills in your instructions) before using it.',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string', enum: names, description: 'The skill to read' } },
      required: ['name'],
    },
    async call(args) {
      const name = String(args['name'] ?? '');
      const skill = skills.find((s) => s.file.name === name);
      return skill ? `# Skill: ${name}\n\n${skill.file.body}` : `No skill named "${name}". Skills: ${names.join(', ')}.`;
    },
  };

  const tools = skills.flatMap(({ file, tools, call }) =>
    tools.map((t): AgentTool => ({
      name: t.name,
      description: skillToolDescription(file.name, t.description),
      inputSchema: inlineRefs(t.inputSchema),
      call: async (args) => shapeResult(await call(t.name, args), { ...(file.localTimes ? { localTimes: file.localTimes } : {}), ...(file.omit ? { omit: file.omit } : {}) }),
    })),
  );
  const openers = skills.flatMap((s) => (s.extension ? [s.extension.open(s.call)] : []));
  const openSession = (ctx: { session: FreesailSessionClient }): SkillSession => {
    const sessions = openers.map((open) => open(ctx));
    return {
      tools: sessions.flatMap((x) => x.tools),
      async surfacesRestored(ids) {
        const notes = await Promise.all(sessions.map((x) => x.surfacesRestored?.(ids).catch(() => '') ?? Promise.resolve('')));
        return notes.filter(Boolean).join('\n');
      },
      dispose: () => sessions.forEach((x) => x.dispose()),
    };
  };
  return {
    prompt: skillsPrompt(skills.map((s) => ({ file: s.file, tools: [...s.tools.map((t) => t.name), ...(s.extension?.tools ?? [])] }))),
    tools: [readSkill, ...tools],
    names,
    openSession,
  };
}

/** The text of an MCP tool result (an error result as "Error: …"). */
function resultText(result: Record<string, unknown>): string {
  const parts = Array.isArray(result['content']) ? (result['content'] as Array<{ type?: string; text?: string }>) : [];
  const text = parts.filter((p) => p.type === 'text' && p.text).map((p) => p.text).join('\n');
  return result['isError'] ? `Error: ${text || 'the tool failed'}` : text;
}

/** A client for one skill's MCP server, reconnecting once when a call fails (the server may have dropped the session). */
function remote(name: string, url: string, headers: Record<string, string>) {
  let client: Promise<Client> | null = null;
  const connect = () => {
    client ??= (async () => {
      const c = new Client({ name: `freesail-agent-skill-${name}`, version: '0.1.0' });
      await c.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }));
      return c;
    })().catch((err: unknown) => { client = null; throw err; });
    return client;
  };
  const call: CallRemote = async (tool, args) => {
    try {
      return resultText(await (await connect()).callTool({ name: tool, arguments: args }));
    } catch (err) {
      logger.warn(`Skill ${name}: ${tool} failed (${String(err)}); reconnecting once`);
      const old = client;
      client = null;
      void old?.then((c) => c.close()).catch(() => {});
      return resultText(await (await connect()).callTool({ name: tool, arguments: args }));
    }
  };
  const list = async (): Promise<RemoteTool[]> => (await (await connect()).listTools()).tools as RemoteTool[];
  return { call, list };
}

/** Loads the skills in `dir` (one folder each, with a SKILL.md), connecting to their tool servers. */
export async function loadSkills(dir: string, env: Record<string, string | undefined>, extensions: Record<string, SkillExtension> = {}): Promise<SkillSet> {
  if (!existsSync(dir)) return buildSkillSet([]);
  const loaded: LoadedSkill[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name, 'SKILL.md');
    if (!entry.isDirectory() || !existsSync(path)) continue;
    let file: SkillFile;
    try {
      file = parseSkill(readFileSync(path, 'utf8'));
    } catch (err) {
      logger.warn(`Skill ${entry.name}: cannot read SKILL.md: ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }
    if (!file.mcp) {
      loaded.push({ file, tools: [], call: async () => 'Error: this skill has no tool server.', ...(extensions[file.name] ? { extension: extensions[file.name]! } : {}) });
      logger.info(`Skill ${file.name}: instructions only`);
      continue;
    }
    const resolved = resolveHeaders(file.headers, env);
    if ('missing' in resolved) {
      logger.info(`Skill ${file.name}: off (set ${resolved.missing.join(', ')} to turn it on)`);
      continue;
    }
    try {
      const server = remote(file.name, file.mcp, resolved.headers);
      const all = await server.list();
      const tools = file.tools ? all.filter((t) => file.tools!.includes(t.name)) : all;
      const absent = (file.tools ?? []).filter((n) => !all.some((t) => t.name === n));
      if (absent.length) logger.warn(`Skill ${file.name}: the server has no ${absent.join(', ')}`);
      const extension = extensions[file.name];
      loaded.push({ file, tools, call: server.call, ...(extension ? { extension } : {}) });
      logger.info(`Skill ${file.name}: ${[...tools.map((t) => t.name), ...(extension?.tools ?? [])].join(', ') || 'no tools'} (${new URL(file.mcp).host})`);
    } catch (err) {
      logger.warn(`Skill ${file.name}: off, cannot reach ${new URL(file.mcp).host}: ${String(err)}`);
    }
  }
  return buildSkillSet(loaded);
}
