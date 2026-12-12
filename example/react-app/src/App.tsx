// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview A basic React application using Freesail
 *
 * An agent builds the UI (A2UI v0.9) beside a chat. One conversation, kept in
 * this browser: its surfaces come back on the next visit. Windows can be
 * minimized or deleted (to the recycle bin), and cards moved between slots.
 */

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { ReactUI, Core } from 'freesail';
import { StandardCatalog } from '@freesail/standard-catalog';
import { ChatCatalog } from '@freesail/chat-catalog';
import { showMoveDemo } from './demo.js';

const CHAT_CATALOG_ID = ChatCatalog.namespace;

/**
 * Derive the gateway base URL.
 *
 * Priority order:
 *  1. VITE_GATEWAY_URL — full URL (https://api.myapp.com) or path prefix (/ or /api/gateway).
 *     Use a path prefix when the gateway is reverse-proxied onto the same domain as the UI.
 *     In that case the app uses relative-origin URLs (/sse, /message) and no CORS is needed.
 *  2. VITE_GATEWAY_PORT — same host as the UI, different port (e.g. 3001 in dev).
 *  3. Default: same host, port 3001.
 */

const ALL_CATALOGS: ReactUI.CatalogDefinition[] = [
  StandardCatalog,
  ChatCatalog,
];

const TYPE_SCALE_KEYS: (keyof ReactUI.FreesailThemeTokens)[] = [
  'typeCaption', 'typeLabel', 'typeBody', 'typeH5', 'typeH4', 'typeH3', 'typeH2', 'typeH1',
];

function bumpFontScale(tokens: ReactUI.FreesailThemeTokens, levels: number): Partial<ReactUI.FreesailThemeTokens> {
  const factor = Math.pow(1.125, levels);
  const result: Partial<ReactUI.FreesailThemeTokens> = {};
  for (const key of TYPE_SCALE_KEYS) {
    const val = tokens[key] as string;
    const match = val.match(/clamp\((\d+(?:\.\d+)?)px,\s*([\d.]+)(cqi),\s*(\d+(?:\.\d+)?)px\)/);
    if (match) {
      const min = Math.round(parseFloat(match[1]) * factor);
      const mid = Math.round(parseFloat(match[2]) * factor * 10) / 10;
      const max = Math.round(parseFloat(match[4]) * factor);
      result[key] = `clamp(${min}px, ${mid}${match[3]}, ${max}px)`;
    }
  }
  return result;
}

const FONT_SCALES: Record<'normal' | 'large', Partial<ReactUI.FreesailThemeTokens>> = {
  normal: {},
  large: bumpFontScale(ReactUI.defaultLightTokens, 2),
};

// A custom hot-pink theme just to show overrides working
const customThemeProps: Partial<ReactUI.FreesailThemeTokens> = {
  primary: '#e11d48', // Rose 600
  primaryHover: '#be123c', // Rose 700
  bgRaised: '#fff1f2', // Rose 50
  radiusMd: '0px', // Square corners for demonstration
};

/**
 * Main App component.
 */
const MIN_CHAT_WIDTH = 260;
const MAX_CHAT_WIDTH = 700;
const DEFAULT_CHAT_WIDTH = 380;

/** The one conversation this browser keeps (its id, made the first time). */
const THREAD = { id: Core.storedThreadId('freesail.basic.thread') };

function App() {
  const [themeMode, setThemeMode] = useState<'light' | 'dark' | 'custom'>('light');
  const [fontSize, setFontSize] = useState<'normal' | 'large'>('normal');
  const [maxConcurrentSurfaces, setMaxConcurrentSurfaces] = useState(2);
  // Bumped when the gateway declines to resume our session. The provider has cleared the
  // stale surfaces by then, so the chat surface has to be rebuilt from scratch.
  const [bootstrapNonce, setBootstrapNonce] = useState(0);

  useEffect(() => {
    const t = setTimeout(() => setMaxConcurrentSurfaces(3), 2 * 60 * 1000);
    return () => clearTimeout(t);
  }, []);
  const [chatWidth, setChatWidth] = useState(DEFAULT_CHAT_WIDTH);
  const isDragging = useRef(false);
  const startX = useRef(0);
  const startWidth = useRef(DEFAULT_CHAT_WIDTH);

  const onMouseDown = useCallback((e: React.MouseEvent) => {
    isDragging.current = true;
    startX.current = e.clientX;
    startWidth.current = chatWidth;
    e.preventDefault();
  }, [chatWidth]);

  useEffect(() => {
    const onMouseMove = (e: MouseEvent) => {
      if (!isDragging.current) return;
      document.body.style.userSelect = 'none';
      const newWidth = startWidth.current + (e.clientX - startX.current);
      setChatWidth(Math.max(MIN_CHAT_WIDTH, Math.min(MAX_CHAT_WIDTH, newWidth)));
    };
    const onMouseUp = () => {
      isDragging.current = false;
      document.body.style.userSelect = '';
    };
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    return () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };
  }, []);

  const baseTokens = themeMode === 'dark'   ? ReactUI.defaultDarkTokens
                   : themeMode === 'custom' ? { ...ReactUI.defaultLightTokens, ...customThemeProps }
                   :                          ReactUI.defaultLightTokens;
  const activeTheme = { ...baseTokens, ...FONT_SCALES[fontSize] };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100vh', fontFamily: 'system-ui, -apple-system, sans-serif' }}>
      <ReactUI.FreesailProvider
          windowed
          transportOptions={{ thread: THREAD }}
          theme={activeTheme}
          catalogs={ALL_CATALOGS}
          additionalCapabilities={{ agentLimits: { maxConcurrentSurfaces: maxConcurrentSurfaces } }}
          onConnectionChange={(connected) => {
            console.log('Connection status:', connected);
          }}
          onSessionInvalidated={(previousSessionId) => {
            console.warn(
              `Session ${previousSessionId} could not be resumed — starting fresh.`
            );
            setBootstrapNonce((n) => n + 1);
          }}
          onError={(error) => {
            console.error('Freesail error:', error);
          }}
          onBeforeCreateSurface={(_surfaceId, _catalogId, _sendDataModel, surfaceManager) => {
            // Count agent created surfaces only (exclude __chat which is created natively)
            const surfaces = surfaceManager.getAllSurfaces().filter(s => s.id !== '__chat');
            if (surfaces.length > maxConcurrentSurfaces) {
              console.warn('Too many surfaces:', surfaces);
              return { allowed: false, message: 'Surface limit reached. Please remove a surface before adding another surface.' };
            }
            return { allowed: true, message: '' };
          }}
        >
          <ChatBootstrapper nonce={bootstrapNonce} />
          <div style={{ display: 'flex', flex: 1, overflow: 'hidden', minHeight: 0 }}>
            {/* Chat Surface — rendered by the agent via A2UI */}
            <div style={{ width: `${chatWidth}px`, flexShrink: 0, display: 'flex', flexDirection: 'column' }}>
              <ReactUI.FreesailSurface surfaceId="__chat" theme={{ ...ReactUI.defaultLightTokens, ...FONT_SCALES[fontSize] }}/>
            </div>

            {/* Drag Handle */}
              <div
                style={{
                  width: '1px',
                  cursor: 'col-resize',
                  background: 'var(--freesail-border)',
                  flexShrink: 0,
                  transition: 'background 0.15s, width 0.15s',
                }}
                onMouseEnter={e => (e.currentTarget.style.background = 'var(--freesail-primary)', e.currentTarget.style.width = '5px')}
                onMouseLeave={e => (e.currentTarget.style.background = 'var(--freesail-border)', e.currentTarget.style.width = '1px')}
                onMouseDown={e => { e.currentTarget.style.background = 'var(--freesail-primary)'; e.currentTarget.style.width = '5px'; onMouseDown(e); }}
                tabIndex={0}
                aria-label="Resize chat panel"
              />

            {/* Main Content */}
            <div style={{
              flex: 1,
              padding: '20px',
              overflow: 'auto',
              backgroundColor: 'var(--freesail-bg, #f8fafc)',
              color: 'var(--freesail-text-foreground, #0f172a)',
            }}>
              <header style={{ marginBottom: '20px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '16px', flexWrap: 'wrap' }}>
                  <h1 style={{ margin: 0, fontSize: '24px' }}>Freesail</h1>
                  <ConnectionIndicator />
                  <DemoButton />
                </div>
                
                {/* Theme Switcher Controls */}
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                  <div style={{ display: 'flex', gap: '8px', background: 'var(--freesail-bg, #e2e8f0)', padding: '4px', borderRadius: 'var(--freesail-radius-md)', outline: '1px solid var(--freesail-border, #a8d6eb)' }}>
                    <ThemeButton active={themeMode === 'light'} onClick={() => setThemeMode('light')}>Light</ThemeButton>
                    <ThemeButton active={themeMode === 'dark'} onClick={() => setThemeMode('dark')}>Dark</ThemeButton>
                    <ThemeButton active={themeMode === 'custom'} onClick={() => setThemeMode('custom')}>Custom (Rose)</ThemeButton>
                  </div>
                  <div style={{ display: 'flex', gap: '8px', background: 'var(--freesail-bg, #e2e8f0)', padding: '4px', borderRadius: 'var(--freesail-radius-md)' }}>
                    <ThemeButton active={fontSize === 'normal'} onClick={() => setFontSize('normal')}>A</ThemeButton>
                    <ThemeButton active={fontSize === 'large'} onClick={() => setFontSize('large')}>A+</ThemeButton>
                  </div>
                </div>
              </header>

              <main>
                <ReactUI.FreesailThreadElsewhere />
                <ShelfBar />
                <SurfaceList />
              </main>
            </div>
          </div>
      </ReactUI.FreesailProvider>
    </div>
  );
}

function ThemeButton({ active, onClick, children }: { active: boolean, onClick: () => void, children: React.ReactNode }) {
  return (
    <button 
      onClick={onClick}
      style={{
        padding: '6px 12px',
        border: 'none',
        borderRadius: 'var(--freesail-radius-sm)',
        background: active ? 'var(--freesail-bg-raised, #fff)' : 'transparent',
        color: active ? 'var(--freesail-text-foreground, #000)' : 'var(--freesail-text-secondary, #666)',
        boxShadow: active ? 'var(--freesail-shadow-sm)' : 'none',
        cursor: 'pointer',
        fontSize: '13px',
        fontWeight: active ? '500' : 'normal',
      }}
    >
      {children}
    </button>
  );
}

// =============================================================================
// Components
// =============================================================================

/**
 * Initializes the __chat surface natively so the agent doesn't need to.
 */
function ChatBootstrapper({ nonce = 0 }: { nonce?: number }) {
  const { surfaceManager } = ReactUI.useFreesailContext();

  useEffect(() => {
    // 1. Create the __chat surface bound to the chat catalog
    surfaceManager.createSurface({
      surfaceId: '__chat',
      catalogId: CHAT_CATALOG_ID,
      sendDataModel: false,
    });

    // 2. Send the component tree (flat adjacency list)
    surfaceManager.updateComponents('__chat', [
      {
        id: 'root',
        component: 'ChatContainer',
        title: 'Chat',
        height: '100%',
        children: ['message_list', 'agent_stream', 'typing', 'chat_input'],
      },
      {
        id: 'message_list',
        component: 'ChatMessageList',
        children: { componentId: 'msg_template', path: '/messages' },
      },
      {
        id: 'msg_template',
        component: 'ChatMessage',
        // Properties flow from scopeData (each message object in /messages)
        // Explicitly bind them to satisfy strict schema validation
        role: { path: 'role' },
        content: { path: 'content' },
        timestamp: { path: 'timestamp' },
      },
      {
        id: 'agent_stream',
        component: 'AgentStream',
        token: { path: '/stream/token' },
        active: { path: '/stream/active' },
      },
      {
        id: 'typing',
        component: 'ChatTypingIndicator',
        visible: { path: '/isTyping' },
        text: 'Thinking...',
      },
      {
        id: 'chat_input',
        component: 'ChatInput',
        placeholder: 'Type a message...',
      },
    ]);

    // 3. Set initial data model
    surfaceManager.updateDataModel('__chat', '/', { messages: [], isTyping: false, stream: { token: '', active: false } });
    // `nonce` re-runs this after a session invalidation wiped the surface.
  }, [surfaceManager, nonce]);

  return null;
}

/** Two windows of tasks to move between days and windows (see demo.ts). */
function DemoButton() {
  const { surfaceManager } = ReactUI.useFreesailContext();
  return (
    <button type="button" className="freesail-text-button" onClick={() => showMoveDemo(surfaceManager, StandardCatalog.namespace)}>
      Drag-and-drop demo
    </button>
  );
}

/**
 * Shows connection status.
 */
function ConnectionIndicator() {
  const { isConnected } = ReactUI.useConnectionStatus();
  const color = isConnected ? '#06b09fff' : '#ef4444'; // Green for connected, Red for offline

  return (
    <div
      aria-label={isConnected ? "Connected" : "Disconnected"}
      style={{ display: 'flex', alignItems: 'center', gap: '8px', color }}
    >
      {isConnected ? (
        // Wifi On Symbol
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M5 12.55a11 11 0 0 1 14.08 0" />
          <path d="M1.42 9a16 16 0 0 1 21.16 0" />
          <path d="M8.53 16.11a6 6 0 0 1 6.95 0" />
          <line x1="12" y1="20" x2="12.01" y2="20" />
        </svg>
      ) : (
        // Wifi Off Symbol
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
          <line x1="2" y1="2" x2="22" y2="22" />
          <path d="M8.53 16.11a6 6 0 0 1 6.95 0" />
          <line x1="12" y1="20" x2="12.01" y2="20" />
          <path d="M5 12.55a11 11 0 0 1 14.08 0" />
          <path d="M1.42 9a16 16 0 0 1 21.16 0" />
        </svg>
      )}
    </div>
  );
}

/**
 * The Minimized tray, and the recycle bin behind a button.
 */
function ShelfBar() {
  const { minimized, bin } = ReactUI.useShelf();
  const [binOpen, setBinOpen] = useState(false);
  if (minimized.length === 0 && bin.length === 0 && !binOpen) return null;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginBottom: '16px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <ReactUI.FreesailMinimized />
        </div>
        <button type="button" className="freesail-text-button" aria-expanded={binOpen} onClick={() => setBinOpen((o) => !o)}>
          Recycle bin ({bin.length})
        </button>
      </div>
      {binOpen && (
        <div style={{ padding: '8px 12px', border: '1px solid var(--freesail-border)', borderRadius: 'var(--freesail-radius-md)', background: 'var(--freesail-bg-raised, #fff)' }}>
          <ReactUI.FreesailRecycleBin />
        </div>
      )}
    </div>
  );
}

/**
 * Renders all active surfaces except __chat (which has its own panel); minimized ones are in the tray.
 */
function SurfaceList() {
  const allSurfaces = ReactUI.useVisibleSurfaces();
  const surfaces = allSurfaces.filter((s) => s.id !== '__chat');

  if (surfaces.length === 0) {
    return null;
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
      {surfaces.map((surface) => (
        <div key={surface.id}>
          <ReactUI.FreesailSurface
            surfaceId={surface.id}
            className="surface-container"
          />
        </div>
      ))}
    </div>
  );
}

export default App;
