// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview FreesailSurface Component
 *
 * The main container component that renders a single A2UI surface.
 * Users drop this into their app to display agent-driven UI.
 */

import React, { useMemo, useCallback, type ReactNode } from 'react';
import { FREESAIL_LOGO_DATA_URI } from './logo.js';
import {
  extractMeta,
  resolveDataBindings,
  evaluateFunction,
  resolveActionContext,
  surfaceTitle,
  describeInstance,
  instanceKey,
  type InstanceIndex,
  type MoveDeclarations,
} from '@freesail/core';
import type {
  SurfaceId,
  A2UIComponent,
  ComponentId,
  ChildList,
  FunctionCall,
} from '@freesail/core';
import { useSurface, useAction } from './hooks.js';
import { registry, type FreesailComponentProps } from './registry.js';
import { useFreesailContext } from './context.js';
import { getDataAtPath } from './utils.js';
import { isFreesailSideEffect } from './types.js';
import { SurfaceWindow } from './shelf.js';
import {
  type FreesailSurfaceTheme,
  surfaceThemeToCssVars,
  type FreesailThemeProp,
  resolveTokens,
  tokensToCssVars,
  type FreesailThemeMode
} from './theme-utils.js';

/**
 * Props for FreesailSurface.
 */
export interface FreesailSurfaceProps {
  /** The surface ID to render */
  surfaceId: SurfaceId;
  /** Optional className for the container */
  className?: string;
  /** Loading state component */
  loading?: ReactNode;
  /** Error state component */
  error?: ReactNode;
  /** Empty state component (when surface exists but has no components) */
  empty?: ReactNode;
  /** Optional theme override for this specific surface */
  theme?: FreesailThemeProp;
  /**
   * Draw it in a window with minimize and delete buttons. Default: the
   * provider's `windowed`. Never for the app's own `__` surfaces.
   */
  windowed?: boolean;
}

/**
 * Dispatch function type for actions.
 */
type ActionDispatch = (
  name: string,
  sourceComponentId: ComponentId,
  context: Record<string, unknown>
) => Promise<void>;

/**
 * Callback for two-way binding: components write values to the local data model.
 */
type DataChangeDispatch = (path: string, value: unknown) => void;

/**
 * Renders a single A2UI surface.
 *
 * This component subscribes to surface updates and automatically
 * re-renders when the component tree or data model changes.
 */
export function FreesailSurface({
  surfaceId,
  className,
  loading = <DefaultLoading />,
  error = <DefaultError />,
  empty = <DefaultLoading />,
  theme,
  windowed,
}: FreesailSurfaceProps) {
  const surface = useSurface(surfaceId);
  const dispatch = useAction(surfaceId);
  const { surfaceManager, windowed: providerWindowed, functions, instances } = useFreesailContext();
  // A control's function call: run by the provider's runner, as the agent's are.
  const runFunction: FunctionCallRunner = useCallback(
    (call, source, scopeData) => { functions?.run(surfaceId, call, { source, scopeData }); },
    [functions, surfaceId]
  );
  const inWindow = (windowed ?? providerWindowed ?? false) && !String(surfaceId).startsWith('__');

  // Two-way binding: input components write to the local data model.
  // This is local only — no network request. The updated data model
  // reaches the server via resolved data bindings in action context
  // or via the sendDataModel metadata mechanism.
  const onDataChange: DataChangeDispatch = useCallback(
    (path: string, value: unknown) => {
      console.log(`[Freesail] onDataChange: surface=${surfaceId} path=${path} value=`, value);
      surfaceManager.updateDataModel(surfaceId, path, value);
    },
    [surfaceManager, surfaceId]
  );

  // Build the component tree
  const renderedTree = useMemo(() => {
    if (!surface) return null;
    if (surface.components.size === 0) return null;
    if (!surface.rootId) return null;

    // What it draws is recorded afresh, for moving things by hand and by the agent.
    instances?.begin(surfaceId);
    return renderComponent(
      surface.rootId,
      surface.components,
      surface.catalogId,
      surface.dataModel,
      surface.dataUpdateTimestamps,
      dispatch,
      onDataChange,
      undefined,
      undefined,
      undefined,
      { surfaceId, ...(functions ? { runFunction } : {}), ...(instances ? { instances } : {}), parentKey: null }
    );
  }, [surface, dispatch, onDataChange, functions, runFunction, instances, surfaceId]);
  // (What it drew is forgotten by the provider when the surface is deleted, never on an unmount:
  // StrictMode unmounts and remounts after drawing, which would forget a surface still shown.)

  // Evaluate developer explicit theme injection
  const developerThemeCssVars = useMemo(() => {
    if (!theme) return {};
    const tokens = resolveTokens(theme);
    if (!tokens) return {};
    const mode = typeof theme === 'string'
      ? (theme as FreesailThemeMode)
      : 'light';
    return tokensToCssVars(tokens, mode);
  }, [theme]);

  // Minimized: not drawn until the user (or the agent) restores it.
  if (surface?.hiddenAt !== undefined) return null;

  // In a window: the surface's title, minimize and delete, then the surface.
  const framed = (content: React.ReactElement) => inWindow && surface
    ? <SurfaceWindow surfaceId={surfaceId} title={surfaceTitle({ id: surface.id as string, rootId: surface.rootId as string | null, components: Array.from(surface.components.values()), dataModel: surface.dataModel })}>{content}</SurfaceWindow>
    : content;

  // Loading state - surface doesn't exist yet
  if (!surface) {
    return <div className={className} style={{ flex: 1, minHeight: 0, ...developerThemeCssVars }}>{loading}</div>;
  }

  // Empty state - surface exists but no components
  if (surface.components.size === 0 || !surface.rootId) {
    return framed(<div className={className} style={{ flex: 1, minHeight: 0, ...developerThemeCssVars }}>{empty}</div>);
  }

  // Check if catalog is registered
  if (!registry.hasCatalog(surface.catalogId)) {
    console.error(`[Freesail] Catalog not registered: ${surface.catalogId}`);
    return framed(<div className={className} style={{ flex: 1, minHeight: 0, ...developerThemeCssVars }}>{error}</div>);
  }

  const rootComponent = surface.components.get('root' as ComponentId);
  const agentSurfaceTheme = rootComponent?.['theme'] as FreesailSurfaceTheme | undefined;
  const agentCssVars = agentSurfaceTheme ? surfaceThemeToCssVars(agentSurfaceTheme) : {};

  const surfaceStyle: React.CSSProperties = {
    flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column',
    containerType: 'inline-size',
    containerName: 'freesail-surface',
    ...developerThemeCssVars,
    ...agentCssVars
  };

  return framed(<div className={className} data-freesail-surface={surfaceId} style={surfaceStyle}>{renderedTree}</div>);
}

// =============================================================================
// Component Renderer
// =============================================================================

/** Runs a control's function call (`onFunctionCall`) on its surface. */
type FunctionCallRunner = (call: FunctionCall, sourceComponentId: ComponentId, scopeData: unknown) => void;

/** What every instance is drawn with: its surface, the provider's runner and index, and its parent. */
interface RenderContext {
  surfaceId: SurfaceId;
  runFunction?: FunctionCallRunner;
  instances?: InstanceIndex;
  parentKey: string | null;
  /** What the parent's type accepts (a Slot takes Cards). */
  parentAccepts?: readonly string[];
  /** Set only for an instance made from a template: its item's data path. */
  itemPath?: string;
}

function renderComponent(
  componentId: ComponentId,
  components: Map<ComponentId, A2UIComponent>,
  catalogId: string,
  dataModel: Record<string, unknown>,
  dataUpdateTimestamps: Record<string, number>,
  dispatch: ActionDispatch,
  onDataChange: DataChangeDispatch,
  scopeData?: unknown,
  keyOverride?: string,
  scopeBasePath?: string,
  ctx?: RenderContext
): ReactNode {
  const componentDef = components.get(componentId);
  if (!componentDef) {
    // Component may arrive in a subsequent update_components batch — render nothing for now
    return null;
  }

  // Get the React component from registry
  const Component = registry.getComponent(catalogId, componentDef.component);
  if (!Component) {
    return <UnknownComponent component={componentDef} />;
  }

  // Its instance key, and what its children are drawn with.
  const declarations = Component as unknown as MoveDeclarations;
  const instance = instanceKey(String(componentId), scopeBasePath);
  const childCtx: RenderContext | undefined = ctx
    ? { surfaceId: ctx.surfaceId, ...(ctx.runFunction ? { runFunction: ctx.runFunction } : {}), ...(ctx.instances ? { instances: ctx.instances } : {}), parentKey: instance, ...(declarations.accepts ? { parentAccepts: declarations.accepts } : {}) }
    : undefined;
  const runFunction = ctx?.runFunction;
  /** For a container: how many it holds. */
  let held = 0;

  // Render children recursively
  let children: ReactNode = null;

  // 1. Handle single child (for Card, etc.)
  if (componentDef.child) {
    children = renderComponent(
      componentDef.child,
      components,
      catalogId,
      dataModel,
      dataUpdateTimestamps,
      dispatch,
      onDataChange,
      scopeData,
      undefined,
      scopeBasePath,
      childCtx
    );
  }
  // 2. Handle multiple standard children (Column, Row, List, etc.)
  else if (componentDef.children) {
    const childList = componentDef.children as ChildList;

    if (Array.isArray(childList)) {
      // Static array of child IDs
      held = childList.length;
      children = childList.map((childId) =>
        renderComponent(childId, components, catalogId, dataModel, dataUpdateTimestamps, dispatch, onDataChange, scopeData, undefined, scopeBasePath, childCtx)
      );
    } else if (typeof childList === 'object' && 'componentId' in childList) {
      // Template for dynamic children
      const template = childList;
      // Resolve relative paths against the current scope's base path so nested
      // templates (e.g. skills inside a developer iteration) work correctly.
      const resolvedTemplatePath = !template.path.startsWith('/') && scopeBasePath
        ? `${scopeBasePath}/${template.path}`
        : template.path;
      const listData = getDataAtPath(dataModel, resolvedTemplatePath);

      if (Array.isArray(listData)) {
        held = listData.length;
        children = listData.map((itemData, index) => {
          // Build the absolute path for this item in the data model
          const itemBasePath = `${resolvedTemplatePath}/${index}`;
          return renderComponent(
            template.componentId,
            components,
            catalogId,
            dataModel,
            dataUpdateTimestamps,
            dispatch,
            onDataChange,
            itemData, // Pass item data as scope
            `${template.componentId}_${(itemData as any)?.id ?? index}`, // Unique key per item
            itemBasePath, // Absolute path for two-way binding
            childCtx ? { ...childCtx, itemPath: itemBasePath } : undefined
          );
        });
      }
    }
  }

  // Resolve data bindings in component properties
  const resolvedProps = resolveDataBindings(componentDef, dataModel, dataUpdateTimestamps, catalogId, registry, scopeData, scopeBasePath);
  const { cleanProps, meta } = extractMeta(resolvedProps, dataModel, componentId);

  // Visibility check: if `visible` resolves to exactly false, skip rendering.
  // Component state override (from show/hide) takes precedence over component prop.
  const visibilityOverride = meta.getComponentState('visible');
  const effectiveVisible = visibilityOverride != null ? visibilityOverride : cleanProps['visible'];
  if (effectiveVisible === false || effectiveVisible === 'false') {
    return null;
  }

  // Build props
  const props: FreesailComponentProps = {
    component: { ...componentDef, ...cleanProps },
    meta,
    children,
    dataModel,
    scopeData,
    onAction: (name, context) => {
      // Resolve data bindings in action context at dispatch time.
      const resolvedContext = resolveActionContext(context, dataModel, catalogId, registry, scopeData);
      return dispatch(name, componentDef.id, resolvedContext);
    },
    onDataChange,
    onFunctionCall: (call) => {
       // The provider's runner, as for the agent's calls: one writer for each effect.
       if (runFunction) {
         runFunction(call, componentDef.id, scopeData);
         return;
       }
       const result = evaluateFunction(call, dataModel, catalogId, registry, scopeData);
       if (!isFreesailSideEffect(result)) return;
       if (result._effect === 'dataModelUpdate') {
         onDataChange(result.path, result.value);
       }
       const action = result._effect === 'actionDispatch'
         ? { name: result.name, context: result.context }
         : result.action;
       if (action) {
         dispatch(action.name, componentDef.id, action.context);
       }
    },
  };

  // Recorded for moving it, or into it; its element marked for the drag (core's rules).
  let dragAttrs: Record<string, string> = {};
  if (ctx?.instances) {
    const drawn = describeInstance({
      surfaceId: String(ctx.surfaceId),
      componentId: String(componentId),
      type: componentDef.component,
      key: instance,
      parentKey: ctx.parentKey,
      ...(ctx.itemPath !== undefined ? { path: ctx.itemPath } : {}),
      props: cleanProps,
      declarations,
      ...(ctx.parentAccepts ? { parentAccepts: ctx.parentAccepts } : {}),
      held,
      action: (componentDef as Record<string, unknown>)['action'],
      sendAction: (name, context) => { void props.onAction?.(name, context); },
    });
    ctx.instances.record(String(ctx.surfaceId), instance, drawn.instance);
    dragAttrs = drawn.attrs;
  }

  try {
    const rendered = <Component key={keyOverride ?? componentId} {...props} />;

    // --- AUTOMATIC DOM TAGGING (WRAPPER APPROACH) ---
    // Use a wrapper div with display:contents so that data attributes
    // stay on a real DOM element instead of leaking as props into
    // functional components.
    const taggedRendered = (
      <div key={keyOverride ?? componentId} data-freesail-component={componentDef.component} data-freesail-id={componentId} {...dragAttrs} style={{ display: 'contents' }}>
        {rendered}
      </div>
    );
    // --------------------------------------------------

    // Apply layout properties (weight, width, height) using a wrapper div.
    // Uses a data attribute so parent layouts (e.g. GridLayout) can override
    // with display:contents if needed.
    const weight = resolvedProps['weight'] as number | undefined;
    const width = resolvedProps['width'] as string | undefined;
    const height = resolvedProps['height'] as string | undefined;
    const flexBasis = resolvedProps['flexBasis'] as string | undefined;
    const minWidth = resolvedProps['minWidth'] as string | undefined;
    const minHeight = resolvedProps['minHeight'] as string | undefined;

    if (weight != null || width != null || height != null || flexBasis != null || minWidth != null || minHeight != null) {
      const wrapperStyle: React.CSSProperties = {
        flex: weight != null ? `${weight} 1 ${flexBasis ?? 'auto'}` : '0 0 auto',
        minWidth: minWidth ?? flexBasis ?? 'min-content',
        minHeight: minHeight ?? 0,
        maxWidth: weight != null && !flexBasis && !minWidth ? 'max-content' : undefined,
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        alignSelf: weight != null ? 'stretch' : undefined,
        width,
        height,
      };

      return (
        <div
          key={keyOverride ?? componentId}
          data-freesail-weight={weight != null ? true : undefined}
          style={wrapperStyle}
        >
          {taggedRendered}
        </div>
      );
    }
    return taggedRendered;
  } catch (err) {
    console.error(`[Freesail] Component render error (${componentDef.component}):`, err);
    return <UnknownComponent component={componentDef} />;
  }
}

// =============================================================================
// Default UI States
// =============================================================================

function DefaultLoading() {
  return (
    <div style={{
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      justifyContent: 'center',
      padding: '40px 16px',
      gap: '16px',
    }}>
      <style>{`
        @keyframes freesail-pulse {
          0%, 100% { opacity: 0.4; transform: scale(0.95); }
          50% { opacity: 1; transform: scale(1); }
        }
        @keyframes freesail-spin {
          0% { transform: rotate(0deg); }
          100% { transform: rotate(360deg); }
        }
      `}</style>
      {FREESAIL_LOGO_DATA_URI ? (
        <img
          src={FREESAIL_LOGO_DATA_URI}
          alt="Loading"
          style={{
            width: '48px',
            height: '48px',
            animation: 'freesail-pulse 1.5s ease-in-out infinite',
          }}
        />
      ) : (
        <div style={{
          width: '32px',
          height: '32px',
          border: '3px solid var(--freesail-border, #e2e8f0)',
          borderTopColor: 'var(--freesail-primary, #2563eb)',
          borderRadius: '50%',
          animation: 'freesail-spin 0.8s linear infinite',
        }} />
      )}
      <span style={{
        fontSize: '13px',
        color: 'var(--freesail-text-secondary, #64748b)',
        letterSpacing: '0.05em',
      }}></span>
    </div>
  );
}

function DefaultError() {
  return (
    <div style={{ padding: '16px', color: '#c00' }}>
      Error: Unable to render surface
    </div>
  );
}

function UnknownComponent({ component }: { component: A2UIComponent }) {
  return (
    <div
      style={{
        padding: '8px',
        border: '1px dashed #f00',
        background: '#fee',
        margin: '4px',
      }}
    >
      <strong>Unknown Component:</strong> {component.component}
      <pre style={{ fontSize: '10px' }}>
        {JSON.stringify(component, null, 2)}
      </pre>
    </div>
  );
}
