// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { fetchFreesailSystemPrompt } from './utils.js';
import type { AgentThread } from './thread-provider.js';

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: unknown;
}

/**
 * Minimal interface for listing and invoking Freesail tools.
 * Implemented by both FreesailSessionClient (per-session) and
 * FreesailAgentRuntime (coordinator-level, for shared cache bootstrap).
 */
export interface FreesailToolProvider {
  getToolDefinitions(): Promise<ToolDefinition[]>;
  callTool(name: string, args: Record<string, unknown>): Promise<string>;
  getSystemPrompt(): Promise<string>;
}

/**
 * Typed interface for interacting with a claimed Freesail gateway session.
 * Passed to AgentFactory so framework-specific agents never touch raw MCP.
 */
/** An image a tool returned (base64, no data: prefix). */
export interface ToolImage {
  mimeType: string;
  data: string;
}

/** A surface's own settings, as `update_surface` takes them. */
export interface SurfaceSettings {
  hidden?: boolean;
  primary?: boolean;
  anchor?: string | { beside: string };
  orientation?: 'vertical' | 'horizontal';
}

/** How a catalog function the agent invoked went: its value, or why it could not run. */
export type CatalogFunctionAnswer = { ok: true; value: unknown } | { ok: false; error: string };

export interface FreesailSessionClient extends FreesailToolProvider {
  /** Like callTool, also returning the images a tool sent (e.g. a photo from get_photo). */
  callToolWithMedia(name: string, args: Record<string, unknown>): Promise<{ text: string; images: ToolImage[] }>;
  readonly sessionId: string;
  /**
   * The thread this session continues, when the client named one and the
   * runtime has a thread provider: the provider's own type (with Freesail
   * Pro's `storeThreads`, the store's ThreadClient: read it when the session
   * starts with `context()`, and add each turn when it ends with `saveTurn()`).
   */
  readonly thread?: AgentThread;

  // Surface management
  createSurface(params: { surfaceId: string; catalogId: string; sendDataModel?: boolean }): Promise<unknown>;
  updateComponents(surfaceId: string, components: unknown[]): Promise<void>;
  deleteSurface(surfaceId: string): Promise<void>;
  /**
   * Change a surface's own settings (`update_surface`); only what is given changes.
   * `hidden` for clients that put surfaces away; `primary`, `anchor` and `orientation` for headsets.
   * Throws with the gateway's reason when it refuses (e.g. a client that cannot hide surfaces).
   */
  updateSurface(surfaceId: string, settings: SurfaceSettings): Promise<void>;
  /**
   * Run one of a surface's catalog functions on the client (`invoke_catalog_function`):
   * ok with its value, or not with the client's or the gateway's reason.
   */
  invokeCatalogFunction(surfaceId: string, call: string, args?: Record<string, unknown>): Promise<CatalogFunctionAnswer>;

  // Data model
  updateDataModel(surfaceId: string, path?: string, value?: unknown): Promise<void>;
  getDataModel(surfaceId: string): Promise<unknown>;

  // Introspection
  getComponentTree(surfaceId: string): Promise<unknown>;
  /** Headset clients: a snapshot of the user's surroundings, as far as the user allows (see get_spatial_model). No photos. */
  getSpatialModel(include?: Array<'room' | 'position' | 'gaze'>): Promise<unknown>;
  /** Headset clients: a photo, of a point the user picked out or of where they look now, if they allow photos (see get_photo). */
  getPhoto(reason: string, of?: string): Promise<{ result: unknown; images: ToolImage[] }>;
  getPendingActions(): Promise<unknown[]>;
  listSessions(): Promise<unknown[]>;

  // Catalog helpers
  getCatalogs(): Promise<unknown[]>;
  getComponentDetails(catalogId: string, components: string[]): Promise<string>;
  getFunctionDetails(catalogId: string, functions: string[]): Promise<string>;

  // getSystemPrompt() (from FreesailToolProvider) gives the prompt for this session's kind of client,
  // kept until its capabilities change.
  /** Forget the kept prompt: the client's capabilities changed. The runtime calls it on `__capabilities_set`. */
  refreshSystemPrompt(): void;
}

export class FreesailSessionClientImpl implements FreesailSessionClient {
  readonly sessionId: string;
  readonly thread?: AgentThread;
  private client: Client;

  constructor(sessionId: string, client: Client, thread?: AgentThread) {
    this.sessionId = sessionId;
    this.client = client;
    if (thread) this.thread = thread;
  }

  private extractText(result: Awaited<ReturnType<Client['callTool']>>): string {
    const content = result.content as Array<{ type: string; text?: string; mimeType?: string }>;
    return content
      // Images stay out of the text (a photo would be hundreds of KB of base64); see callToolWithMedia.
      .map(c => c.type === 'text' ? c.text ?? '' : c.type === 'image' ? `[image: ${c.mimeType ?? 'unknown'}]` : JSON.stringify(c))
      .join('\n');
  }

  private extractImages(result: Awaited<ReturnType<Client['callTool']>>): ToolImage[] {
    const content = result.content as Array<{ type: string; data?: string; mimeType?: string }>;
    return content
      .filter((c) => c.type === 'image' && typeof c.data === 'string' && typeof c.mimeType === 'string')
      .map((c) => ({ mimeType: c.mimeType!, data: c.data! }));
  }

  private extractResult(result: Awaited<ReturnType<Client['callTool']>>): unknown {
    const text = this.extractText(result);
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }

  async createSurface(params: { surfaceId: string; catalogId: string; sendDataModel?: boolean }): Promise<unknown> {
    const result = await this.client.callTool({
      name: 'create_surface',
      arguments: { ...params, sessionId: this.sessionId },
    });
    return this.extractResult(result);
  }

  async updateComponents(surfaceId: string, components: unknown[]): Promise<void> {
    await this.client.callTool({
      name: 'update_components',
      arguments: { surfaceId, sessionId: this.sessionId, components },
    });
  }

  async deleteSurface(surfaceId: string): Promise<void> {
    await this.client.callTool({
      name: 'delete_surface',
      arguments: { surfaceId, sessionId: this.sessionId },
    });
  }

  async updateSurface(surfaceId: string, settings: SurfaceSettings): Promise<void> {
    const result = await this.client.callTool({
      name: 'update_surface',
      arguments: { surfaceId, sessionId: this.sessionId, ...settings },
    });
    if (result.isError) throw new Error(this.errorOf(result));
  }

  async invokeCatalogFunction(surfaceId: string, call: string, args?: Record<string, unknown>): Promise<CatalogFunctionAnswer> {
    const result = await this.client.callTool({
      name: 'invoke_catalog_function',
      arguments: { surfaceId, sessionId: this.sessionId, call, ...(args ? { args } : {}) },
    });
    const answer = this.extractResult(result) as { success?: unknown; value?: unknown; error?: unknown } | string;
    if (answer && typeof answer === 'object' && answer.success === true) return { ok: true, value: answer.value ?? null };
    return { ok: false, error: answer && typeof answer === 'object' && typeof answer.error === 'string' ? answer.error : this.errorOf(result) };
  }

  /** The reason a tool gave for refusing: its `error` field, or its text. */
  private errorOf(result: Awaited<ReturnType<Client['callTool']>>): string {
    const parsed = this.extractResult(result) as { error?: unknown } | string;
    if (parsed && typeof parsed === 'object' && typeof parsed.error === 'string') return parsed.error;
    return typeof parsed === 'string' && parsed ? parsed : 'failed';
  }

  async updateDataModel(surfaceId: string, path?: string, value?: unknown): Promise<void> {
    const args: Record<string, unknown> = { surfaceId, sessionId: this.sessionId };
    if (path !== undefined) args['path'] = path;
    if (value !== undefined) args['value'] = value;
    await this.client.callTool({ name: 'update_data_model', arguments: args });
  }

  async getDataModel(surfaceId: string): Promise<unknown> {
    const result = await this.client.callTool({
      name: 'get_data_model',
      arguments: { surfaceId, sessionId: this.sessionId },
    });
    return this.extractResult(result);
  }

  async getComponentTree(surfaceId: string): Promise<unknown> {
    const result = await this.client.callTool({
      name: 'get_component_tree',
      arguments: { surfaceId, sessionId: this.sessionId },
    });
    return this.extractResult(result);
  }

  async getSpatialModel(include?: Array<'room' | 'position' | 'gaze'>): Promise<unknown> {
    const result = await this.client.callTool({
      name: 'get_spatial_model',
      arguments: { sessionId: this.sessionId, ...(include ? { include } : {}) },
    });
    return this.extractResult(result);
  }

  async getPhoto(reason: string, of?: string): Promise<{ result: unknown; images: ToolImage[] }> {
    const result = await this.client.callTool({
      name: 'get_photo',
      arguments: { sessionId: this.sessionId, reason, ...(of ? { of } : {}) },
    });
    return { result: this.extractResult(result), images: this.extractImages(result) };
  }

  async getPendingActions(): Promise<unknown[]> {
    const result = await this.client.callTool({
      name: 'get_pending_actions',
      arguments: { sessionId: this.sessionId },
    });
    const parsed = this.extractResult(result);
    return Array.isArray(parsed) ? parsed : [];
  }

  async listSessions(): Promise<unknown[]> {
    const result = await this.client.callTool({ name: 'list_sessions', arguments: {} });
    const parsed = this.extractResult(result);
    return Array.isArray(parsed) ? parsed : [];
  }

  async getCatalogs(): Promise<unknown[]> {
    const result = await this.client.callTool({
      name: 'get_catalogs',
      arguments: { sessionId: this.sessionId },
    });
    const parsed = this.extractResult(result);
    return Array.isArray(parsed) ? parsed : [];
  }

  async getComponentDetails(catalogId: string, components: string[]): Promise<string> {
    const result = await this.client.callTool({
      name: 'get_component_details',
      arguments: { sessionId: this.sessionId, catalogId, components },
    });
    return this.extractText(result);
  }

  async getFunctionDetails(catalogId: string, functions: string[]): Promise<string> {
    const result = await this.client.callTool({
      name: 'get_function_details',
      arguments: { sessionId: this.sessionId, catalogId, functions },
    });
    return this.extractText(result);
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<string> {
    const result = await this.client.callTool({ name, arguments: args });
    return this.extractText(result);
  }

  async callToolWithMedia(name: string, args: Record<string, unknown>): Promise<{ text: string; images: ToolImage[] }> {
    const result = await this.client.callTool({ name, arguments: args });
    return { text: this.extractText(result), images: this.extractImages(result) };
  }

  async getToolDefinitions(): Promise<ToolDefinition[]> {
    const { tools } = await this.client.listTools();
    return tools.map(t => ({
      name: t.name,
      description: t.description ?? '',
      inputSchema: t.inputSchema,
    }));
  }

  /**
   * The system prompt for this session's kind of client (the renderer it
   * declared: a page, a headset), fetched once and kept until the client's
   * capabilities change (`refreshSystemPrompt`).
   */
  getSystemPrompt(): Promise<string> {
    if (!this.systemPrompt) {
      this.systemPrompt = fetchFreesailSystemPrompt(this.client, this.sessionId)
        .catch((err: unknown) => { this.systemPrompt = null; throw err; });
    }
    return this.systemPrompt;
  }

  /** The client's capabilities changed (it may be another kind of client): fetch the prompt again when next asked. */
  refreshSystemPrompt(): void {
    this.systemPrompt = null;
  }

  private systemPrompt: Promise<string> | null = null;
}
