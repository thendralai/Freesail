// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * Swapping a token between IWSDK's near grab (OneHandGrabbable,
 * TwoHandsGrabbable) and its distance grab (DistanceGrabbable).
 *
 * IWSDK's GrabSystem gives each grabbable a `Handle` component when it
 * qualifies, but only if the entity has none yet, and takes it away only when
 * the Handle itself is removed. So removing DistanceGrabbable and adding
 * OneHandGrabbable left the distance handle in place: no near handle was made,
 * and the object kept the distance handle's `pointerEventsType = { deny:
 * 'grab' }`, so the hand's grab pointer never saw it (22 Nov 2026: a marble
 * pinched with the fingertips on it was never picked up). Its handle also
 * binds pointer listeners on the object and keeps no way to unbind them.
 *
 * So a swap takes the old Handle off (IWSDK then cancels it and lets every
 * pointer in again) and the listeners its handle bound, before the new
 * grabbable is added.
 */

type Listener = (event: unknown) => void;

/** What a swap needs of an entity (an IWSDK Entity has all of it). */
export interface GrabEntity {
  readonly object3D?: unknown;
  getComponents(): ReadonlyArray<{ id?: string } | undefined>;
  removeComponent(component: never): unknown;
}

interface Listening {
  _listeners?: Record<string, Listener[] | undefined>;
  removeEventListener(type: string, listener: Listener): void;
}

/** The listeners each token's grab handle bound on its object. */
const bound = new WeakMap<object, Array<[string, Listener]>>();

function listening(entity: GrabEntity): Listening | null {
  const obj = entity.object3D as Partial<Listening> | undefined;
  return obj && typeof obj.removeEventListener === 'function' ? (obj as Listening) : null;
}

/** Adds a grab component (by `add`), noting the listeners its handle binds on the object. */
export function addGrabbable(entity: GrabEntity, add: () => void): void {
  const obj = listening(entity);
  const before = new Map(Object.entries(obj?._listeners ?? {}).map(([type, list]) => [type, [...(list ?? [])]]));
  add();
  if (!obj) return;
  const added: Array<[string, Listener]> = [];
  for (const [type, list] of Object.entries(obj._listeners ?? {})) {
    for (const listener of list ?? []) if (!before.get(type)?.includes(listener)) added.push([type, listener]);
  }
  bound.set(entity, added);
}

/** Takes off the grab handle IWSDK made for the entity, and the listeners it bound. Call after removing its grab component. */
export function dropGrabHandle(entity: GrabEntity): void {
  const obj = listening(entity);
  for (const [type, listener] of bound.get(entity) ?? []) obj?.removeEventListener(type, listener);
  bound.delete(entity);
  const handle = entity.getComponents().find((c) => c?.id === 'Handle');
  if (handle) entity.removeComponent(handle as never);
}
