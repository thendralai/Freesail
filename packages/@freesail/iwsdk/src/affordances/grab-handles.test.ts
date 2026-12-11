// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, expect, it } from 'vitest';
import { addGrabbable, dropGrabHandle, type GrabEntity } from './grab-handles.js';

type Listener = (event: unknown) => void;

/** An object with three.js-style listeners, and an entity holding components by id, like IWSDK's. */
function fakeEntity() {
  const object3D = {
    _listeners: {} as Record<string, Listener[]>,
    pointerEventsType: 'all' as unknown,
    addEventListener(type: string, l: Listener) { (this._listeners[type] ??= []).push(l); },
    removeEventListener(type: string, l: Listener) {
      const list = this._listeners[type];
      const i = list?.indexOf(l) ?? -1;
      if (i >= 0) list.splice(i, 1);
    },
  };
  const components = new Set<{ id: string }>();
  const Handle = { id: 'Handle' };
  const entity: GrabEntity & { components: Set<{ id: string }> } = {
    object3D,
    components,
    getComponents: () => [...components],
    removeComponent: ((c: { id: string }) => {
      components.delete(c);
      // IWSDK's GrabSystem, on the Handle leaving: cancel it and let every pointer in.
      if (c === Handle) object3D.pointerEventsType = 'all';
    }) as never,
  };
  /** What GrabSystem does when a grabbable qualifies: a handle only if there is none yet. */
  const qualify = (deny: string) => {
    if (components.has(Handle)) return;
    object3D.addEventListener('pointerdown', () => {});
    object3D.addEventListener('pointerup', () => {});
    object3D.pointerEventsType = { deny };
    components.add(Handle);
  };
  return { entity, object3D, Handle, qualify };
}

describe('swapping near and far grab', () => {
  it('without dropping the handle, the far one stays and the grab pointer is still denied (the bug)', () => {
    const { object3D, qualify } = fakeEntity();
    qualify('grab'); // far
    qualify('ray'); // near, refused: a Handle is there
    expect(object3D.pointerEventsType).toEqual({ deny: 'grab' });
  });

  it('dropping the old handle lets the near handle be made, open to the grab pointer', () => {
    const { entity, object3D, Handle, qualify } = fakeEntity();
    addGrabbable(entity, () => qualify('grab'));
    dropGrabHandle(entity);
    expect(entity.components.has(Handle)).toBe(false);
    addGrabbable(entity, () => qualify('ray'));
    expect(object3D.pointerEventsType).toEqual({ deny: 'ray' });
    expect(entity.components.has(Handle)).toBe(true);
  });

  it("takes off the old handle's listeners, keeping everyone else's", () => {
    const { entity, object3D, qualify } = fakeEntity();
    const ours: Listener = () => {};
    object3D.addEventListener('pointerdown', ours);
    addGrabbable(entity, () => qualify('grab'));
    expect(object3D._listeners.pointerdown).toHaveLength(2);
    dropGrabHandle(entity);
    expect(object3D._listeners.pointerdown).toEqual([ours]);
    expect(object3D._listeners.pointerup).toEqual([]);
    addGrabbable(entity, () => qualify('ray'));
    dropGrabHandle(entity);
    expect(object3D._listeners.pointerdown).toEqual([ours]);
  });

  it('is safe with no handle and no object', () => {
    const bare: GrabEntity = { getComponents: () => [], removeComponent: (() => {}) as never };
    expect(() => { dropGrabHandle(bare); addGrabbable(bare, () => {}); }).not.toThrow();
  });
});
