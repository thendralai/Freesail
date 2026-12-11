// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Renders all active surfaces (mirrors example/react-app's SurfaceList),
 * using @freesail/lit's SurfacesController (the Lit analogue of ReactUI.useSurfaces()).
 * Must be rendered as a descendant of <freesail-provider> in the DOM.
 */

import { LitElement, html, nothing, type TemplateResult } from 'lit';
import { SurfacesController, ShelfController } from '@freesail/lit';

export class AppSurfacesElement extends LitElement {
  private readonly _surfaces: SurfacesController;
  private readonly _shelf: ShelfController;
  private _binOpen = false;

  constructor() {
    super();
    this._surfaces = new SurfacesController(this);
    this._shelf = new ShelfController(this);
  }

  /** The Minimized tray, and the recycle bin behind a button (mirrors the React app's ShelfBar). */
  private _shelfBar(): TemplateResult | typeof nothing {
    const { minimized, bin } = this._shelf;
    if (minimized.length === 0 && bin.length === 0 && !this._binOpen) return nothing;
    return html`
      <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:16px">
        <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
          <div style="flex:1;min-width:0"><freesail-minimized></freesail-minimized></div>
          <button type="button" class="freesail-text-button" aria-expanded=${String(this._binOpen)} @click=${() => { this._binOpen = !this._binOpen; this.requestUpdate(); }}>
            Recycle bin (${bin.length})
          </button>
        </div>
        ${this._binOpen
          ? html`<div style="padding:8px 12px;border:1px solid var(--freesail-border);border-radius:var(--freesail-radius-md);background:var(--freesail-bg-raised, #fff)">
              <freesail-recycle-bin></freesail-recycle-bin>
            </div>`
          : nothing}
      </div>
    `;
  }

  override createRenderRoot(): this {
    return this;
  }

  override render(): TemplateResult | typeof nothing {
    // "__chat" is bootstrapped eagerly by <lit-app-chat> and has its own
    // dedicated panel — exclude it here so it isn't rendered twice. Minimized ones are in the tray.
    const surfaces = this._surfaces.surfaces.filter((s) => s.id !== '__chat' && s.hiddenAt === undefined);
    const bar = this._shelfBar();
    if (surfaces.length === 0) return bar;

    return html`
      ${bar}
      <div style="display:flex;flex-direction:column;gap:20px">
        ${surfaces.map((s) => html`<freesail-surface surface-id=${s.id} class="surface-container"></freesail-surface>`)}
      </div>
    `;
  }
}

if (!customElements.get('lit-app-surfaces')) {
  customElements.define('lit-app-surfaces', AppSurfacesElement);
}

declare global {
  interface HTMLElementTagNameMap {
    'lit-app-surfaces': AppSurfacesElement;
  }
}
