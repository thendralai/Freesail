// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Moving things by hand on a page: the drag controller
 *
 * One controller for every 2D renderer (React, Lit), DOM only, so the
 * thresholds, the long press and the keys are the same everywhere. A renderer
 * marks what it drew (`DRAG_ATTRS` on each instance's element, and the
 * instance in an `InstanceIndex`); the controller does the rest, and makes
 * every move through core's `moveComponent`, so a move by hand obeys the same
 * rules as the agent's (`.agents/slot-2d-plan.md`, decided 29 Nov 2026):
 *
 * - Mouse: press and move past 4 px. Touch and pen: press and hold 350 ms
 *   (a short vibration where there is one), then move; a quick drag still
 *   scrolls. Keyboard: focus the thing, Space or Enter to pick it up, the
 *   arrows through the positions of every container that takes it, Space or
 *   Enter to drop, Escape to put it back.
 * - While carrying, every container that would take it shows its outline, a
 *   line shows where it would go, the window scrolls near its edges, and a
 *   live region tells screen readers what happens.
 * - Refused or put back, it glides back (at once with reduced motion) and the
 *   agent is told nothing. Moved, its own action is sent (`DrawnInstance.moved`).
 * - What the user carries can vanish (the agent removed it): the carry ends
 *   quietly.
 */

import { moveComponent, type InstanceRef } from './move.js';
import type { MoveContext } from './protocol.js';
import type { InstanceIndex } from './instance-index.js';
import type { SurfaceManager } from './surface.js';

/** The attributes a renderer puts on the element of each instance it draws. */
export const DRAG_ATTRS = {
  /** The surface it is on. */
  surface: 'data-fs-surface',
  /** Its instance key (`instanceKey`). */
  key: 'data-fs-key',
  /** Its parent's instance key ('' at the root). */
  parent: 'data-fs-parent',
  /** On something the user can move. */
  movable: 'data-fs-movable',
  /** On a container things can be moved into. */
  container: 'data-fs-container',
  /** Inside a container, the element its things are laid out in (below its label): where the line goes. */
  dropArea: 'data-fs-drop-area',
} as const;

/** How far a mouse moves before a press becomes a drag, px. */
export const DRAG_THRESHOLD = 4;
/** How long a touch or pen is held before it picks the thing up, ms. */
export const LONG_PRESS = 350;
/** How far a touch may move before the hold is a scroll instead, px. */
export const LONG_PRESS_SLOP = 8;
/** How near the window's edge the pointer scrolls it, px. */
const SCROLL_EDGE = 32;
const SCROLL_STEP = 16;
/** How long a refused or put-back thing takes to glide back, ms. */
const GLIDE = 180;

export interface DragControllerOptions {
  manager: SurfaceManager;
  instances: InstanceIndex;
  /** Where it listens (the document by default). */
  root?: Document | HTMLElement;
  /** A move was made (after the moved thing's own action). */
  onMove?: (from: InstanceRef, move: MoveContext) => void;
}

interface Target {
  ref: InstanceRef;
  el: Element;
  box: HTMLElement;
  horizontal: boolean;
}

type Phase =
  | { kind: 'idle' }
  | { kind: 'pressed'; ref: InstanceRef; el: Element; x: number; y: number; pointer: string; timer?: ReturnType<typeof setTimeout> }
  | {
      kind: 'carrying';
      via: 'pointer' | 'keyboard';
      ref: InstanceRef;
      el: Element;
      box: HTMLElement;
      targets: Target[];
      over: Target | null;
      index: number;
      ghost?: HTMLElement;
      start: { x: number; y: number };
      rect: DOMRect;
    };

const STYLE_ID = 'freesail-drag-styles';
const STYLES = `
.fs-dragging, .fs-dragging * { user-select: none !important; -webkit-user-select: none !important; cursor: grabbing !important; }
.fs-drag-source { opacity: 0.4; }
.fs-drop-ok { outline: 2px dashed var(--freesail-primary, #2563eb); outline-offset: 2px; }
.fs-drop-over { outline-style: solid; }
.fs-drag-ghost { position: fixed; z-index: 2147483000; pointer-events: none; margin: 0; opacity: 0.9; box-shadow: 0 8px 24px rgba(0,0,0,0.2); }
.fs-drop-line { position: fixed; z-index: 2147483001; pointer-events: none; background: var(--freesail-primary, #2563eb); border-radius: 1px; }
.fs-drag-live { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
`;

/** A value for an attribute selector, quoted as CSS needs (keys hold '@' and '/'). */
const attr = (value: string): string => value.replace(/["\\]/g, '\\$&');

/** Whether a node is a document (by its type: `instanceof` fails across windows and in test DOMs). */
const isDocument = (node: Document | HTMLElement): node is Document => node.nodeType === 9;

const INTERACTIVE = 'input, textarea, select, button, a[href], [contenteditable=""], [contenteditable="true"]';

export class DragController {
  private phase: Phase = { kind: 'idle' };
  private suppressClick = false;
  private live: HTMLElement | undefined;
  private line: HTMLElement | undefined;
  private observer: MutationObserver | undefined;
  private readonly root: Document | HTMLElement;
  private readonly doc: Document;

  constructor(private readonly options: DragControllerOptions) {
    this.root = options.root ?? document;
    this.doc = isDocument(this.root) ? this.root : this.root.ownerDocument;
  }

  /** Start listening. */
  attach(): void {
    if (!this.doc.getElementById(STYLE_ID)) {
      const style = this.doc.createElement('style');
      style.id = STYLE_ID;
      style.textContent = STYLES;
      this.doc.head.appendChild(style);
    }
    this.root.addEventListener('pointerdown', this.onPointerDown as EventListener);
    this.doc.addEventListener('pointermove', this.onPointerMove as EventListener);
    this.doc.addEventListener('pointerup', this.onPointerUp as EventListener);
    this.doc.addEventListener('pointercancel', this.onPointerCancel as EventListener);
    this.doc.addEventListener('touchmove', this.onTouchMove, { passive: false });
    this.doc.addEventListener('contextmenu', this.onContextMenu, true);
    this.root.addEventListener('click', this.onClick, true);
    this.root.addEventListener('keydown', this.onKeyDown as EventListener);
    // Movable things take the keyboard's focus.
    this.observer = new MutationObserver(() => this.makeFocusable());
    this.observer.observe(isDocument(this.root) ? this.root.body : this.root, { childList: true, subtree: true });
    this.makeFocusable();
  }

  /** Stop listening; a carry under way is put back. */
  dispose(): void {
    this.cancel(true);
    this.root.removeEventListener('pointerdown', this.onPointerDown as EventListener);
    this.doc.removeEventListener('pointermove', this.onPointerMove as EventListener);
    this.doc.removeEventListener('pointerup', this.onPointerUp as EventListener);
    this.doc.removeEventListener('pointercancel', this.onPointerCancel as EventListener);
    this.doc.removeEventListener('touchmove', this.onTouchMove);
    this.doc.removeEventListener('contextmenu', this.onContextMenu, true);
    this.root.removeEventListener('click', this.onClick, true);
    this.root.removeEventListener('keydown', this.onKeyDown as EventListener);
    this.observer?.disconnect();
    this.live?.remove();
    this.line?.remove();
  }

  /** Whether something is being carried (for tests and renderers). */
  get carrying(): boolean {
    return this.phase.kind === 'carrying';
  }

  // ==========================================================================
  // What is drawn
  // ==========================================================================

  private refOf(el: Element): InstanceRef | null {
    const surfaceId = el.getAttribute(DRAG_ATTRS.surface);
    const key = el.getAttribute(DRAG_ATTRS.key);
    return surfaceId !== null && key !== null ? { surfaceId, key } : null;
  }

  /** The element that has a box: an instance's own, or its first child's when it is only a wrapper (display: contents). */
  private boxOf(el: Element): HTMLElement {
    const view = this.doc.defaultView;
    const contents = (el as HTMLElement).style?.display === 'contents' || view?.getComputedStyle(el).display === 'contents';
    return ((contents ? el.firstElementChild : el) ?? el) as HTMLElement;
  }

  private makeFocusable(): void {
    for (const el of this.root.querySelectorAll(`[${DRAG_ATTRS.movable}]`)) {
      const box = this.boxOf(el);
      if (!box.hasAttribute('tabindex')) box.tabIndex = 0;
      if (!box.hasAttribute('aria-roledescription')) box.setAttribute('aria-roledescription', 'movable');
    }
  }

  /** The instances drawn directly in a container, in order, leaving out the one carried. */
  private itemsIn(target: Target, carried?: InstanceRef): Element[] {
    const selector = `[${DRAG_ATTRS.surface}="${attr(target.ref.surfaceId)}"][${DRAG_ATTRS.parent}="${attr(target.ref.key)}"]`;
    return [...this.doc.querySelectorAll(selector)].filter((el) => {
      const ref = this.refOf(el);
      return !(carried && ref && ref.surfaceId === carried.surfaceId && ref.key === carried.key);
    });
  }

  private name(ref: InstanceRef, el?: Element): string {
    const instance = this.options.instances.instance(ref.surfaceId, ref.key);
    // Its own name, label or title (a card's), before the words drawn on it.
    const named = (k: string) => (typeof instance?.props[k] === 'string' && instance.props[k] ? (instance.props[k] as string) : undefined);
    const label = instance?.name ?? named('label') ?? named('title');
    if (label) return label;
    const text = el ? this.boxOf(el).textContent?.replace(/\s+/g, ' ').trim() : '';
    return text ? text.slice(0, 60) : 'this';
  }

  private canMove(from: InstanceRef, to: InstanceRef): boolean {
    return typeof moveComponent(this.options.manager, this.options.instances, from, to, 0, true) !== 'string';
  }

  // ==========================================================================
  // Pointer
  // ==========================================================================

  private readonly onPointerDown = (e: PointerEvent): void => {
    if (e.button !== 0 || this.phase.kind !== 'idle') return;
    const target = e.target as Element | null;
    const el = target?.closest?.(`[${DRAG_ATTRS.movable}]`);
    if (!el) return;
    // A control on the thing (a button, a field) keeps its own press.
    if (target!.closest(INTERACTIVE) && el.contains(target!.closest(INTERACTIVE))) return;
    const ref = this.refOf(el);
    if (!ref || !this.options.instances.instance(ref.surfaceId, ref.key)?.movable) return;
    const pressed: Phase = { kind: 'pressed', ref, el, x: e.clientX, y: e.clientY, pointer: e.pointerType || 'mouse' };
    if (pressed.pointer !== 'mouse') {
      pressed.timer = setTimeout(() => {
        if (this.phase !== pressed) return;
        (navigator as Navigator & { vibrate?: (ms: number) => boolean }).vibrate?.(10);
        this.start('pointer', pressed.x, pressed.y);
      }, LONG_PRESS);
    }
    this.phase = pressed;
  };

  private readonly onPointerMove = (e: PointerEvent): void => {
    const phase = this.phase;
    if (phase.kind === 'pressed') {
      const d = Math.hypot(e.clientX - phase.x, e.clientY - phase.y);
      if (phase.pointer === 'mouse') {
        if (d > DRAG_THRESHOLD) this.start('pointer', phase.x, phase.y, e.clientX, e.clientY);
      } else if (d > LONG_PRESS_SLOP) {
        // Moved before the hold: a scroll, not a pick-up.
        clearTimeout(phase.timer);
        this.phase = { kind: 'idle' };
      }
      return;
    }
    if (phase.kind === 'carrying' && phase.via === 'pointer') this.follow(e.clientX, e.clientY);
  };

  private readonly onPointerUp = (): void => {
    const phase = this.phase;
    if (phase.kind === 'pressed') {
      clearTimeout(phase.timer);
      this.phase = { kind: 'idle' };
    } else if (phase.kind === 'carrying' && phase.via === 'pointer') {
      this.drop();
    }
  };

  private readonly onPointerCancel = (): void => {
    if (this.phase.kind === 'pressed') {
      clearTimeout(this.phase.timer);
      this.phase = { kind: 'idle' };
    } else if (this.phase.kind === 'carrying' && this.phase.via === 'pointer') {
      this.cancel();
    }
  };

  private readonly onTouchMove = (e: TouchEvent): void => {
    // Carrying, a touch moves the thing, not the page.
    if (this.phase.kind === 'carrying') e.preventDefault();
  };

  private readonly onContextMenu = (e: Event): void => {
    // A long press would open the browser's menu.
    if (this.phase.kind !== 'idle') e.preventDefault();
  };

  private readonly onClick = (e: Event): void => {
    // The release that ends a drag is not a click on what was dropped.
    if (!this.suppressClick) return;
    this.suppressClick = false;
    e.stopPropagation();
    e.preventDefault();
  };

  // ==========================================================================
  // Keyboard
  // ==========================================================================

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    const phase = this.phase;
    if (phase.kind === 'carrying') {
      if (e.key === 'Escape') {
        e.preventDefault();
        this.cancel();
      } else if (phase.via === 'keyboard') {
        if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault();
          this.drop();
        } else if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
          e.preventDefault();
          this.step(1);
        } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
          e.preventDefault();
          this.step(-1);
        }
      }
      return;
    }
    if (phase.kind !== 'idle' || (e.key !== ' ' && e.key !== 'Enter')) return;
    const target = e.target as Element | null;
    const el = target?.closest?.(`[${DRAG_ATTRS.movable}]`);
    // Only the thing itself, focused: a button on it keeps its keys.
    if (!el || this.boxOf(el) !== target) return;
    const ref = this.refOf(el);
    if (!ref || !this.options.instances.instance(ref.surfaceId, ref.key)?.movable) return;
    e.preventDefault();
    this.phase = { kind: 'pressed', ref, el, x: 0, y: 0, pointer: 'keyboard' };
    this.start('keyboard', 0, 0);
  };

  /** Keyboard: the next or previous position, through every container that takes it, in the page's order. */
  private step(by: 1 | -1): void {
    const phase = this.phase;
    if (phase.kind !== 'carrying') return;
    if (!this.refresh(phase)) return this.cancel(true);
    const positions: Array<{ target: Target; index: number }> = [];
    for (const target of phase.targets) {
      const n = this.itemsIn(target, phase.ref).length;
      for (let i = 0; i <= n; i++) positions.push({ target, index: i });
    }
    if (positions.length === 0) return;
    const at = positions.findIndex((p) => p.target === phase.over && p.index === phase.index);
    const next = positions[Math.max(0, Math.min(positions.length - 1, (at < 0 ? 0 : at + by)))]!;
    this.over(next.target, next.index);
    const n = this.itemsIn(next.target, phase.ref).length;
    this.announce(`${this.name(next.target.ref, next.target.el)}, ${next.index + 1} of ${n + 1}.`);
  }

  // ==========================================================================
  // Carrying
  // ==========================================================================

  private start(via: 'pointer' | 'keyboard', x: number, y: number, nowX = x, nowY = y): void {
    const pressed = this.phase;
    if (pressed.kind !== 'pressed') return;
    clearTimeout(pressed.timer);
    const { ref, el } = pressed;
    const box = this.boxOf(el);
    const targets: Target[] = [];
    for (const c of this.doc.querySelectorAll(`[${DRAG_ATTRS.container}]`)) {
      const to = this.refOf(c);
      if (!to || !this.canMove(ref, to)) continue;
      const instance = this.options.instances.instance(to.surfaceId, to.key);
      const target: Target = { ref: to, el: c, box: this.boxOf(c), horizontal: instance?.props['direction'] === 'horizontal' };
      target.box.classList.add('fs-drop-ok');
      targets.push(target);
    }
    box.classList.add('fs-drag-source');
    // No text is selected while carrying (a mouse drag would select what it passes over).
    this.doc.getSelection?.()?.removeAllRanges();
    this.doc.documentElement.classList.add('fs-dragging');
    const rect = box.getBoundingClientRect();
    let ghost: HTMLElement | undefined;
    if (via === 'pointer') {
      ghost = box.cloneNode(true) as HTMLElement;
      ghost.classList.remove('fs-drag-source');
      ghost.classList.add('fs-drag-ghost');
      ghost.removeAttribute('tabindex');
      ghost.setAttribute('aria-hidden', 'true');
      // On the body it is outside the theme's variables, and the thing's own inline style
      // (a card's `position: relative`) would beat the stylesheet: what it looks like, set inline.
      const look = this.doc.defaultView?.getComputedStyle(box);
      Object.assign(ghost.style, {
        position: 'fixed', zIndex: '2147483000', pointerEvents: 'none', margin: '0', boxSizing: 'border-box',
        left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px`,
        ...(look ? { background: look.backgroundColor, color: look.color, font: look.font, borderRadius: look.borderRadius, padding: look.padding, gap: look.gap, border: `${look.borderTopWidth} ${look.borderTopStyle} ${look.borderTopColor}` } : {}),
        boxShadow: '0 8px 24px rgba(0,0,0,0.2)',
      });
      this.doc.body.appendChild(ghost);
    }
    this.phase = { kind: 'carrying', via, ref, el, box, targets, over: null, index: 0, ...(ghost ? { ghost } : {}), start: { x, y }, rect };
    const name = this.name(ref, el);
    if (via === 'keyboard') {
      // Starts where it is: its own container and place, when that takes it back.
      const parent = el.getAttribute(DRAG_ATTRS.parent) ?? '';
      const home = targets.find((t) => t.ref.surfaceId === ref.surfaceId && t.ref.key === parent);
      const siblings = home ? [...this.doc.querySelectorAll(`[${DRAG_ATTRS.surface}="${attr(ref.surfaceId)}"][${DRAG_ATTRS.parent}="${attr(parent)}"]`)] : [];
      const index = Math.max(0, siblings.indexOf(el));
      if (home) this.over(home, index);
      else if (targets[0]) this.over(targets[0], 0);
      const where = this.phase.kind === 'carrying' && this.phase.over ? ` ${this.name(this.phase.over.ref, this.phase.over.el)}, ${this.phase.index + 1} of ${this.itemsIn(this.phase.over, ref).length + 1}.` : '';
      this.announce(`Picked up ${name}.${where} Use the arrow keys to move it, Space to drop it, Escape to put it back.`);
    } else {
      this.announce(`Picked up ${name}.`);
      if (nowX !== x || nowY !== y) this.follow(nowX, nowY);
    }
  }

  /** Pointer: the thing follows it, and the container under it shows where it would go. */
  private follow(x: number, y: number): void {
    const phase = this.phase;
    if (phase.kind !== 'carrying') return;
    if (!this.refresh(phase)) return this.cancel(true);
    if (phase.ghost) phase.ghost.style.transform = `translate(${x - phase.start.x}px, ${y - phase.start.y}px)`;
    const under = this.doc.elementFromPoint?.(x, y);
    const container = under?.closest(`[${DRAG_ATTRS.container}]`);
    const target = container ? phase.targets.find((t) => t.el === container) : undefined;
    if (target) this.over(target, this.indexAt(target, x, y, phase.ref));
    else this.over(null, 0);
    this.scrollNear(y);
  }

  /** Where in a container a point is: the number of its things before it. */
  private indexAt(target: Target, x: number, y: number, carried: InstanceRef): number {
    let index = 0;
    for (const item of this.itemsIn(target, carried)) {
      const r = this.boxOf(item).getBoundingClientRect();
      const before = target.horizontal
        ? r.bottom < y || (r.top <= y && x > r.left + r.width / 2)
        : y > r.top + r.height / 2;
      if (before) index++;
    }
    return index;
  }

  private over(target: Target | null, index: number): void {
    const phase = this.phase;
    if (phase.kind !== 'carrying') return;
    if (phase.over && phase.over !== target) phase.over.box.classList.remove('fs-drop-over');
    phase.over = target;
    phase.index = index;
    if (!target) {
      if (this.line) this.line.style.display = 'none';
      return;
    }
    target.box.classList.add('fs-drop-over');
    this.showLine(target, index, phase.ref);
  }

  /** The line where the thing would go: before the thing at `index`, or after the last. */
  private showLine(target: Target, index: number, carried: InstanceRef): void {
    if (!this.line) {
      this.line = this.doc.createElement('div');
      this.line.className = 'fs-drop-line';
      this.line.setAttribute('aria-hidden', 'true');
      this.doc.body.appendChild(this.line);
    }
    const items = this.itemsIn(target, carried);
    // The area its things are laid out in, below its label, when it marks one.
    const area = (target.box.querySelector<HTMLElement>(`[${DRAG_ATTRS.dropArea}]`) ?? target.box).getBoundingClientRect();
    const at = items[index] ? this.boxOf(items[index]!).getBoundingClientRect() : undefined;
    const last = items.length > 0 ? this.boxOf(items[items.length - 1]!).getBoundingClientRect() : undefined;
    const style = this.line.style;
    style.display = 'block';
    if (target.horizontal) {
      const left = at ? at.left - 3 : last ? last.right + 1 : area.left + 2;
      const r = at ?? last ?? area;
      Object.assign(style, { left: `${left}px`, top: `${r.top}px`, width: '2px', height: `${Math.max(r.height, 16)}px` });
    } else {
      const top = at ? at.top - 3 : last ? last.bottom + 1 : area.top + 2;
      Object.assign(style, { left: `${area.left}px`, top: `${top}px`, width: `${Math.max(area.width, 16)}px`, height: '2px' });
    }
  }

  private scrollNear(y: number): void {
    const view = this.doc.defaultView;
    if (!view) return;
    if (y < SCROLL_EDGE) view.scrollBy(0, -SCROLL_STEP);
    else if (y > view.innerHeight - SCROLL_EDGE) view.scrollBy(0, SCROLL_STEP);
  }

  /**
   * After the page was drawn again (the agent changed a surface, or a
   * renderer replaced its elements): the carried thing and the places that
   * take it, found again by their marks. False when the thing is gone (the
   * agent removed it): the carry then ends quietly.
   */
  private refresh(phase: Extract<Phase, { kind: 'carrying' }>): boolean {
    const find = (ref: InstanceRef, mark: string) =>
      this.doc.querySelector(`[${DRAG_ATTRS.surface}="${attr(ref.surfaceId)}"][${DRAG_ATTRS.key}="${attr(ref.key)}"][${mark}]`);
    for (const target of phase.targets) {
      if (target.el.isConnected) continue;
      const el = find(target.ref, DRAG_ATTRS.container);
      if (!el) continue;
      target.el = el;
      target.box = this.boxOf(el);
      target.box.classList.add('fs-drop-ok');
      if (phase.over === target) target.box.classList.add('fs-drop-over');
    }
    if (phase.el.isConnected) return true;
    const el = find(phase.ref, DRAG_ATTRS.movable);
    if (!el) return false;
    phase.el = el;
    phase.box = this.boxOf(el);
    phase.box.classList.add('fs-drag-source');
    return true;
  }

  private drop(): void {
    const phase = this.phase;
    if (phase.kind !== 'carrying') return;
    if (!this.refresh(phase)) return this.cancel(true);
    const { over, index, ref } = phase;
    if (!over) return this.cancel();
    const n = this.itemsIn(over, ref).length;
    const result = moveComponent(this.options.manager, this.options.instances, ref, over.ref, index);
    if (typeof result === 'string') {
      this.announce(`It doesn't go there. Put back.`);
      return this.end(false);
    }
    // Its own action, with the move in its context (an instance drawn before the move).
    this.options.instances.instance(ref.surfaceId, ref.key)?.moved?.(result);
    this.options.onMove?.(ref, result);
    this.announce(`Moved to ${this.name(over.ref, over.el)}, ${result.to.index + 1} of ${n + 1}. Dropped.`);
    this.end(true, phase.via === 'keyboard' ? { surfaceId: over.ref.surfaceId, parent: over.ref.key, index: result.to.index } : undefined);
  }

  /** Put back: refused, Escape, or let go outside any container. `quiet`: it vanished, nothing to say. */
  private cancel(quiet = false): void {
    if (this.phase.kind === 'pressed') {
      clearTimeout(this.phase.timer);
      this.phase = { kind: 'idle' };
      return;
    }
    if (this.phase.kind !== 'carrying') return;
    if (!quiet) this.announce('Put back.');
    this.end(false);
  }

  private end(moved: boolean, focus?: { surfaceId: string; parent: string; index: number }): void {
    const phase = this.phase;
    if (phase.kind !== 'carrying') return;
    for (const t of phase.targets) t.box.classList.remove('fs-drop-ok', 'fs-drop-over');
    phase.box.classList.remove('fs-drag-source');
    this.doc.documentElement.classList.remove('fs-dragging');
    if (this.line) this.line.style.display = 'none';
    const ghost = phase.ghost;
    if (ghost) {
      const reduced = this.doc.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
      if (moved || reduced) ghost.remove();
      else {
        ghost.style.transition = `transform ${GLIDE}ms ease-out`;
        ghost.style.transform = 'translate(0px, 0px)';
        setTimeout(() => ghost.remove(), GLIDE);
      }
    }
    if (phase.via === 'pointer') {
      this.suppressClick = true;
      // A drag that ends outside the page sends no click: don't swallow the next one.
      setTimeout(() => { this.suppressClick = false; }, 0);
    }
    if (phase.via === 'keyboard') {
      // Focus stays with the thing, in its new place once drawn there (or where it was).
      setTimeout(() => {
        const el = focus
          ? this.doc.querySelectorAll(`[${DRAG_ATTRS.surface}="${attr(focus.surfaceId)}"][${DRAG_ATTRS.parent}="${attr(focus.parent)}"]`)[focus.index]
          : phase.el.isConnected ? phase.el : undefined;
        if (el) this.boxOf(el).focus?.();
      }, 0);
    }
    this.phase = { kind: 'idle' };
  }

  private announce(text: string): void {
    if (!this.live) {
      this.live = this.doc.createElement('div');
      this.live.className = 'fs-drag-live';
      this.live.setAttribute('aria-live', 'polite');
      this.live.setAttribute('role', 'status');
      this.doc.body.appendChild(this.live);
    }
    this.live.textContent = text;
  }
}
