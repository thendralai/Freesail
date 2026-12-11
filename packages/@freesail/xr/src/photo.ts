// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Photos for the agent, from any headset camera
 *
 * While the user allows camera photos (the `view` sense), a renderer runs the
 * headset camera (a PhotoCamera), so a photo can be taken at the very moment
 * of a gesture (a pinch at a toy) even if the user looks away before the
 * agent asks for it. Photos are shrunk to about 1024 px JPEG, can mark the
 * spot the user pointed at, and stay on the headset until the agent pulls
 * them with get_photo (get_spatial_model's `view`).
 */

import type { Vec3 } from './math.js';

export interface CapturedPhoto {
  mimeType: 'image/jpeg';
  /** Base64, no data: prefix. */
  data: string;
  width: number;
  height: number;
  takenAt: number;
}

/** Where the user pointed, in a photo: u, v from 0 to 1 (left to right, top to bottom). */
export interface PhotoMark {
  u: number;
  v: number;
}

/** A rotation, as a unit quaternion. */
export interface Quat {
  x: number;
  y: number;
  z: number;
  w: number;
}

export type PhotoCameraState = 'off' | 'starting' | 'on' | 'unavailable';

/** A frame from a camera, as drawn onto a canvas. */
export type PhotoFrame = CanvasImageSource & { width: number; height: number };

/** The headset camera, as a renderer provides it. */
export interface PhotoCamera {
  /** Horizontal field of view of the camera image, degrees. */
  readonly fovDeg: number;
  readonly state: PhotoCameraState;
  /** Start the stream (the browser may ask for camera permission the first time). */
  enable(): void;
  /** Stop the stream. */
  disable(): void;
  /**
   * Take a photo now, shrunk for the agent (see encodePhoto). With `markFor`
   * (given the frame's aspect, returns where to ring), the spot the user
   * pointed at is marked. Null when the camera isn't running yet.
   */
  capture(markFor?: (aspect: number) => PhotoMark | null): CapturedPhoto | null;
}

/**
 * Horizontal field of view assumed for the camera image, degrees. Browsers
 * don't say how the camera's lens maps the room, so marking a pointed spot is
 * approximate: tune this per device.
 */
export const DEFAULT_CAMERA_FOV = 80;
/** Longest side of a photo sent to the agent, pixels. */
export const PHOTO_MAX_SIDE = 1024;
const JPEG_QUALITY = 0.75;

/** `v` rotated by the inverse of the unit quaternion `q`. */
function unrotate(v: Vec3, q: Quat): Vec3 {
  // Rotating by the conjugate: t = 2 (u x v), v' = v + w t + u x t, with u = -q.xyz.
  const ux = -q.x, uy = -q.y, uz = -q.z;
  const tx = 2 * (uy * v.z - uz * v.y);
  const ty = 2 * (uz * v.x - ux * v.z);
  const tz = 2 * (ux * v.y - uy * v.x);
  return {
    x: v.x + q.w * tx + (uy * tz - uz * ty),
    y: v.y + q.w * ty + (uz * tx - ux * tz),
    z: v.z + q.w * tz + (ux * ty - uy * tx),
  };
}

/**
 * Where a world point appears in a photo taken from `eye` with orientation
 * `orientation` (looking down -Z), or null when it is behind the camera or
 * outside the picture.
 */
export function projectToPhoto(point: Vec3, eye: Vec3, orientation: Quat, fovDeg: number, aspect: number): PhotoMark | null {
  const p = unrotate({ x: point.x - eye.x, y: point.y - eye.y, z: point.z - eye.z }, orientation);
  if (p.z > -0.01) return null;
  const tanH = Math.tan(((fovDeg * Math.PI) / 180) / 2);
  const tanV = tanH / aspect;
  const u = 0.5 + p.x / -p.z / (2 * tanH);
  const v = 0.5 - p.y / -p.z / (2 * tanV);
  return u >= 0 && u <= 1 && v >= 0 && v <= 1 ? { u, v } : null;
}

/**
 * Shrink a camera frame to a JPEG for the agent, ringing `markFor`'s spot if
 * given. Null without a canvas (outside a browser) or for an empty frame.
 */
export function encodePhoto(frame: PhotoFrame, markFor?: (aspect: number) => PhotoMark | null): CapturedPhoto | null {
  if (typeof document === 'undefined' || frame.width === 0 || frame.height === 0) return null;
  const mark = markFor?.(frame.width / frame.height) ?? null;
  const k = Math.min(1, PHOTO_MAX_SIDE / Math.max(frame.width, frame.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(frame.width * k);
  canvas.height = Math.round(frame.height * k);
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(frame, 0, 0, canvas.width, canvas.height);
  if (mark) {
    const r = Math.max(18, canvas.width * 0.05);
    ctx.lineWidth = Math.max(3, r * 0.18);
    ctx.strokeStyle = '#ffde38';
    ctx.beginPath();
    ctx.arc(mark.u * canvas.width, mark.v * canvas.height, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(0,0,0,0.6)';
    ctx.lineWidth = Math.max(1, r * 0.06);
    ctx.beginPath();
    ctx.arc(mark.u * canvas.width, mark.v * canvas.height, r + ctx.lineWidth * 2, 0, Math.PI * 2);
    ctx.stroke();
  }
  const url = canvas.toDataURL('image/jpeg', JPEG_QUALITY);
  return { mimeType: 'image/jpeg', data: url.slice(url.indexOf(',') + 1), width: canvas.width, height: canvas.height, takenAt: Date.now() };
}
