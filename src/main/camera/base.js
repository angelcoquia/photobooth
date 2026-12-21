'use strict';
const EventEmitter = require('events');

/**
 * Camera driver interface. Every driver (demo, Nikon, ...) implements this; the rest of the app
 * only talks to CameraManager, which talks to a driver.
 *
 * Events:
 *   'frame'  (jpegBuffer)                live-view frame
 *   'status' ({state, message})          state: connecting | connected | error | disconnected
 */
class CameraDriver extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.opts = opts;
    this.connected = false;
    this.model = null;
    this.liveViewActive = false;
  }

  /** Human readable name for the UI. */
  get label() { return 'Camera'; }

  /** If true, preview + capture are done in the renderer (webcam / HDMI capture card). */
  get rendererSide() { return false; }

  /** Try to connect. Throw with a clear, operator-friendly message on failure. */
  async connect() { throw new Error('not implemented'); }

  async disconnect() { await this.stopLiveView().catch(() => {}); this.connected = false; }

  async startLiveView() {}

  async stopLiveView() {}

  /** Take a picture and write a JPEG to `destFile` (without extension changes). Returns the final path. */
  async capture(_destFile) { throw new Error('not implemented'); }

  /** Battery percent 0-100, or null if the camera does not report it. */
  async getBattery() { return null; }

  /** Cheap check used by the reconnect loop while connected. Throw if the camera is gone. */
  async ping() {}
}

module.exports = { CameraDriver };
