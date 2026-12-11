// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview A surface's window, the Minimized tray and the recycle bin
 *
 * With `<freesail-provider windowed>`, each of the agent's surfaces is drawn
 * in a small window whose bar has its title and minimize and delete buttons.
 * Minimized surfaces are listed by `<freesail-minimized>` (pick one to restore
 * it); deleted ones go to `<freesail-recycle-bin>`, the thread's recycle bin,
 * from which the user restores them or which they clear. The app places both.
 * The logic is core's `SurfaceShelf`; the look is core's stylesheet, shared
 * with the React renderer. Light DOM, like the other Freesail elements.
 */

import { LitElement, html, nothing, svg, type TemplateResult } from 'lit';
import { deletedWhen, ensureSurfaceWindowStyles } from '@freesail/core';
import type { FreesailContextValue, SurfaceId } from '@freesail/core';
import { ContextConsumer } from '@lit/context';
import { ShelfController } from './controllers.js';
import { freesailContext } from './context.js';

const icon = (body: TemplateResult) => html`<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const minimizeIcon = () => icon(svg`<line x1="5" y1="18" x2="19" y2="18" />`);
const deleteIcon = () => icon(svg`<path d="M3 6h18" /><path d="M8 6V4h8v2" /><path d="M19 6l-1 14H6L5 6" />`);
const restoreIcon = () => icon(svg`<path d="M3 12a9 9 0 1 0 3-6.7" /><path d="M3 3v6h6" />`);
/** A window: on a Minimized chip, bringing the surface back (the counterpart of the minimize bar). */
const windowIcon = () => icon(svg`<rect x="4" y="5" width="16" height="14" rx="2" /><line x1="4" y1="9" x2="20" y2="9" />`);

/** A surface's window: its title, minimize and delete, then the surface. */
export function surfaceWindow(context: FreesailContextValue, surfaceId: SurfaceId, title: string, content: TemplateResult): TemplateResult {
  ensureSurfaceWindowStyles();
  return html`
    <section class="freesail-window" aria-label=${title} data-freesail-window=${surfaceId}>
      <div class="freesail-window__bar">
        <span class="freesail-window__title" title=${title}>${title}</span>
        <button type="button" class="freesail-icon-button" aria-label=${`Minimize ${title}`} title="Minimize" @click=${() => context.shelf?.minimize(surfaceId)}>
          ${minimizeIcon()}
        </button>
        <button type="button" class="freesail-icon-button freesail-icon-button--delete" aria-label=${`Delete ${title}`} title="Delete" @click=${() => context.shelf?.delete(surfaceId)}>
          ${deleteIcon()}
        </button>
      </div>
      <div class="freesail-window__body">${content}</div>
    </section>
  `;
}

/**
 * `<freesail-minimized>`: the Minimized tray, a chip for each minimized
 * surface. Pick one to restore it; the window icon on it says so (the bin
 * keeps its undo arrow). A chip has
 * no delete button (29 Nov 2026): a surface is deleted only from its window,
 * once shown, so a tap on the tray never deletes one by accident. Draws
 * nothing when nothing is minimized. `label` (default
 * "Minimized"; empty for none).
 */
export class FreesailMinimizedElement extends LitElement {
  static override properties = { label: { type: String } };

  label: string;
  private readonly _shelf: ShelfController;

  constructor() {
    super();
    this.label = 'Minimized';
    this._shelf = new ShelfController(this);
  }

  override createRenderRoot(): this {
    return this;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    ensureSurfaceWindowStyles();
  }

  override render(): TemplateResult | typeof nothing {
    const items = this._shelf.minimized;
    if (items.length === 0) return nothing;
    return html`
      <nav class="freesail-minimized" aria-label=${this.label || 'Minimized'}>
        ${this.label ? html`<span class="freesail-minimized__label">${this.label}</span>` : nothing}
        ${items.map((item) => html`
          <span class="freesail-chip">
            <button type="button" class="freesail-chip__restore" title=${`Restore ${item.title}`} @click=${() => this._shelf.restore(item.surfaceId)}>
              ${item.changed ? html`<span class="freesail-changed-dot" aria-label="Changed since minimized"></span>` : nothing}
              <span class="freesail-chip__title">${item.title}</span>
              <span class="freesail-chip__icon">${windowIcon()}</span>
            </button>
          </span>
        `)}
      </nav>
    `;
  }
}

/**
 * `<freesail-recycle-bin>`: the surfaces the user deleted, most recent first,
 * each with Restore, and Clear bin to empty it for good. `label` (default
 * "Recycle bin"; empty for none).
 */
export class FreesailRecycleBinElement extends LitElement {
  static override properties = { label: { type: String } };

  label: string;
  private readonly _shelf: ShelfController;

  constructor() {
    super();
    this.label = 'Recycle bin';
    this._shelf = new ShelfController(this);
  }
  private _timer: ReturnType<typeof setInterval> | undefined;

  override createRenderRoot(): this {
    return this;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    ensureSurfaceWindowStyles();
    // "5 min ago" moves on while the bin is open.
    this._timer = setInterval(() => this.requestUpdate(), 30_000);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    if (this._timer) clearInterval(this._timer);
    this._timer = undefined;
  }

  override render(): TemplateResult {
    const items = this._shelf.bin;
    const now = Date.now();
    return html`
      <section class="freesail-bin" aria-label=${this.label || 'Recycle bin'}>
        <div class="freesail-bin__head">
          ${this.label ? html`<span class="freesail-bin__label">${this.label}</span>` : nothing}
          <button type="button" class="freesail-text-button freesail-text-button--danger" ?disabled=${items.length === 0} @click=${() => this._shelf.clearBin()}>Clear bin</button>
        </div>
        ${items.length === 0
          ? html`<div class="freesail-bin__empty">The recycle bin is empty.</div>`
          : html`<ul class="freesail-bin__list">
              ${items.map((item) => html`
                <li class="freesail-bin__item">
                  <span class="freesail-bin__title" title=${item.title}>${item.title}</span>
                  <span class="freesail-bin__when">${deletedWhen(item.at, now)}</span>
                  <button
                    type="button"
                    class="freesail-icon-button"
                    aria-label=${`Restore ${item.title}`}
                    title=${item.blocked ? 'Something with the same name is showing' : 'Restore'}
                    ?disabled=${item.blocked === true}
                    @click=${() => this._shelf.restoreFromBin(item.surfaceId)}
                  >${restoreIcon()}</button>
                </li>
              `)}
            </ul>`}
      </section>
    `;
  }
}

if (!customElements.get('freesail-minimized')) {
  customElements.define('freesail-minimized', FreesailMinimizedElement);
}
if (!customElements.get('freesail-recycle-bin')) {
  customElements.define('freesail-recycle-bin', FreesailRecycleBinElement);
}

declare global {
  interface HTMLElementTagNameMap {
    'freesail-minimized': FreesailMinimizedElement;
    'freesail-recycle-bin': FreesailRecycleBinElement;
    'freesail-thread-elsewhere': FreesailThreadElsewhereElement;
  }
}

/**
 * `<freesail-thread-elsewhere>`: says the conversation is open in another
 * tab, with "Use here" to take it back. Draws nothing while this tab has it.
 * `message` (default "This conversation is open in another tab.").
 */
export class FreesailThreadElsewhereElement extends LitElement {
  static override properties = { message: { type: String } };

  message: string;
  private readonly _context: ContextConsumer<typeof freesailContext, FreesailThreadElsewhereElement>;

  constructor() {
    super();
    this.message = 'This conversation is open in another tab.';
    this._context = new ContextConsumer(this, { context: freesailContext, subscribe: true });
  }

  override createRenderRoot(): this {
    return this;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    ensureSurfaceWindowStyles();
  }

  override render(): TemplateResult | typeof nothing {
    const value = this._context.value;
    if (!value?.threadElsewhere) return nothing;
    return html`
      <div class="freesail-elsewhere" role="status">
        <span class="freesail-elsewhere__text">${this.message}</span>
        <button type="button" class="freesail-text-button" @click=${() => value.useThreadHere?.()}>Use here</button>
      </div>
    `;
  }
}

if (!customElements.get('freesail-thread-elsewhere')) {
  customElements.define('freesail-thread-elsewhere', FreesailThreadElsewhereElement);
}
