// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview One agent per session: a LangChain chat model with the gateway's tools
 *
 * The runtime makes one of these for each session it claims. What the user
 * types arrives as an action on the `__chat` surface; the agent answers in
 * that surface (streamed as it is written) and builds surfaces with the
 * gateway's tools. Things the user does on a surface (a button, a move) join
 * the turn under way, or start one; things the client notes (surfaces
 * brought back) are told with the next turn.
 */

import { AIMessage, HumanMessage, SystemMessage, ToolMessage, type BaseMessage } from '@langchain/core/messages';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type { DynamicStructuredTool } from '@langchain/core/tools';
import { ChatMirror, NoteBuffer, SessionEvents, TurnQueue, type FreesailAgent, type FreesailSessionClient, type FreesailToolProvider, type SessionNotification } from '@freesail/agent-runtime';
import { NativeLogger } from '@freesail/logger';
import { sessionTools } from './tools.js';

const logger = new NativeLogger('basic-agent');

/** The most tool rounds in one turn, so a model that keeps calling tools can't run forever. */
const MAX_TOOL_ROUNDS = 20;

export interface BasicAgentOptions {
  session: FreesailSessionClient;
  model: BaseChatModel;
  /** The runtime: it lists the gateway's tools. */
  runtime: FreesailToolProvider;
  /** The app's own instructions, added to the gateway's system prompt. */
  instructions?: string;
}

/** The text of a model response, however the provider shaped its content. */
function textOf(message: { content?: unknown } | null | undefined): string {
  const content = message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((part: { text?: string }) => part.text ?? '').join('');
  return '';
}

export class BasicAgent implements FreesailAgent {
  private readonly session: FreesailSessionClient;
  private readonly model: BaseChatModel;
  private readonly runtime: FreesailToolProvider;
  private readonly instructions: string | undefined;
  /** What each Freesail event means to the model (the runtime's). */
  private readonly events = new SessionEvents();
  /** Things to tell the model with the next turn. */
  private readonly notes = new NoteBuffer();
  /** The conversation, shown in the client's `__chat` surface. */
  private readonly chat: ChatMirror;
  /** One turn at a time; what arrives meanwhile joins it at the next tool round. */
  private readonly turns = new TurnQueue({
    run: (turn) => this.runTurn(turn.message, turn.fromUser ? turn.display ?? turn.message : undefined),
    onError: (error) => logger.error(`[${this.sessionId}] Turn failed:`, error),
  });
  private history: BaseMessage[] = [];
  private tools: Promise<DynamicStructuredTool[]> | null = null;

  constructor(private readonly sessionId: string, options: BasicAgentOptions) {
    this.session = options.session;
    this.model = options.model;
    this.runtime = options.runtime;
    this.instructions = options.instructions;
    this.chat = new ChatMirror(options.session);
  }

  async onSessionConnected(): Promise<void> {
    logger.info(`[${this.sessionId}] Session connected`);
  }

  async onSessionDisconnected(): Promise<void> {
    this.history = [];
    this.chat.clear();
    logger.info(`[${this.sessionId}] Session disconnected`);
  }

  async onSessionNotification(notification: SessionNotification): Promise<void> {
    const event = this.events.describe(notification);
    switch (event.kind) {
      case 'chat':
        await this.turns.submit({ message: event.text, fromUser: true, display: event.display });
        return;
      case 'voice':
        await this.turns.join({ message: this.events.voice(event.transcript, event.environment), fromUser: true, display: event.transcript });
        return;
      case 'turn':
        await this.turns.interrupt(event.text);
        return;
      case 'note':
        this.notes.add(event.text);
        return;
      case 'restored':
        this.notes.add(...event.notes);
        return;
      case 'left':
        this.notes.add(event.note);
        return;
      case 'log':
        logger.info(`[${this.sessionId}] ${event.text}`);
        return;
      default:
        // 'entered', 'returned' (a headset's room) and 'ignore': nothing to do here.
        return;
    }
  }

  /** One turn: the model, and its tool rounds until it answers without tools. */
  private async runTurn(message: string, shown: string | undefined): Promise<void> {
    try {
      await this.chat.start(shown);
      const reply = await this.ask(
        `[Session] Use sessionId "${this.sessionId}" with every tool. The local time is ${new Date().toString()}.\n` +
          this.notes.take() +
          message,
      );
      await this.chat.finish(reply);
    } catch (error) {
      logger.error(`[${this.sessionId}] Chat error:`, error);
      await this.chat.fail('Something went wrong on my side.');
    }
  }

  private async ask(message: string): Promise<string> {
    const system = new SystemMessage(await this.systemPrompt());
    const tools = await this.sessionTools();
    const model = (this.model as unknown as { bindTools(tools: DynamicStructuredTool[]): BaseChatModel }).bindTools(tools);
    this.history.push(new HumanMessage(message));
    for (let round = 0; ; round++) {
      const response = await this.stream(model, [system, ...this.history]);
      const calls = (response as AIMessage).tool_calls ?? [];
      if (calls.length === 0 || round >= MAX_TOOL_ROUNDS) {
        const text = textOf(response);
        if (text.trim()) this.history.push(new AIMessage(text));
        return text;
      }
      this.history.push(new AIMessage({ content: response.content, tool_calls: calls }));
      for (const call of calls) {
        const found = tools.find((t) => t.name === call.name);
        let result: string;
        try {
          result = found ? String(await found.invoke(call.args)) : `Unknown tool: ${call.name}`;
        } catch (error) {
          result = `Error: ${error instanceof Error ? error.message : String(error)}`;
        }
        this.history.push(new ToolMessage({ content: result, name: call.name, tool_call_id: call.id ?? call.name }));
      }
      // What the user did meanwhile (pressed a button, moved a card) joins before the next round.
      const meanwhile = this.turns.takeInterrupts();
      if (meanwhile) this.history.push(new HumanMessage(meanwhile));
    }
  }

  /** The model's answer, streamed into the chat as it comes. */
  private async stream(model: BaseChatModel, messages: BaseMessage[]): Promise<AIMessage> {
    let whole: AIMessage | null = null;
    for await (const chunk of await model.stream(messages)) {
      const text = textOf(chunk);
      if (text) void this.chat.token(text);
      whole = whole ? (whole as unknown as { concat(c: unknown): AIMessage }).concat(chunk) : (chunk as unknown as AIMessage);
    }
    return whole ?? new AIMessage('');
  }

  /** The gateway's prompt for this kind of client (a page, a headset), and the app's instructions. */
  private async systemPrompt(): Promise<string> {
    const gateway = await this.session.getSystemPrompt();
    return this.instructions ? `${gateway}\n\n${this.instructions}` : gateway;
  }

  private sessionTools(): Promise<DynamicStructuredTool[]> {
    this.tools ??= this.runtime.getToolDefinitions().then((definitions) => sessionTools(definitions, this.session));
    this.tools.catch(() => { this.tools = null; });
    return this.tools;
  }
}
