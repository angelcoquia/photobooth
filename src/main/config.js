'use strict';
// App-wide settings (hardware, flow, sharing). Per-event things (theme, templates, paper) live in event.json.
const path = require('path');
const crypto = require('crypto');
const EventEmitter = require('events');
const { readJsonSync, writeFileAtomicSync, deepMerge } = require('./util');

const DEFAULTS = {
  version: 1,
  dataDir: null, // null = <Documents>/PhotoBooth
  admin: {
    pinHash: null, // null = default PIN 1234 (forced change suggested on first open)
    pinSalt: null,
    shortcut: 'Ctrl+Shift+A',
  },
  camera: {
    driver: 'demo', // demo | nikon | fuji-hdmi | webcam
    // Preview can come from a different source than capture (e.g. webcam preview + DSLR capture).
    previewSource: 'camera', // camera | webcam
    previewWebcamId: null,
    webcamId: null, // device for 'webcam' and 'fuji-hdmi' drivers
    webcamLabel: null, // device IDs can change after re-plugging; the label is the fallback
    previewWebcamLabel: null,
    webcamResolution: '1920x1080',
    mirrorPreview: true,
    keepLiveViewOnAttract: false,
    nikon: {
      backend: 'auto', // auto | digicamcontrol | gphoto2
      dccUrl: 'http://127.0.0.1:5513',
      dccExe: 'C:\\Program Files (x86)\\digiCamControl\\CameraControl.exe',
      autoLaunchDcc: true,
      captureTimeoutSec: 20,
      liveViewFps: 15,
      stopLiveViewForCapture: true,
    },
    lowBatteryPercent: 25,
    blackFrameDetect: true, // HDMI capture: warn when the signal is black / missing
  },
  printer: {
    name: null, // Windows printer name, or '__file__' for print-to-file
    engine: 'gdi', // gdi | xps (Windows only)
    borderless: true,
    paperMatch: '', // optional override: exact paper-size name to use
    scalePercent: 100, // >100 = zoom in (useful to hide white edges), <100 = shrink
    offsetXmm: 0,
    offsetYmm: 0,
    minSecondsPerPrint: 55, // SELPHY needs ~50-60 s per 4x6; guards against double printing
    jobTimeoutSec: 240,
    demoSecondsPerPrint: 8,
    printCutGuides: true,
  },
  display: {
    guestDisplayId: null, // null = primary
    adminDisplayId: null, // null = "the other one", else same as guest
    kiosk: true,
  },
  flow: {
    shutterKeys: ['Space', 'Enter'],
    retakeKey: 'KeyR',
    cancelKey: 'Escape',
    countdownSec: 3,
    firstCountdownSec: 3,
    betweenShotsSec: 1.5,
    retakes: 1, // 0, 1, or -1 for unlimited
    copiesPerSession: 1,
    reviewTimeoutSec: 45,
    reviewTimeoutAction: 'print', // print | finish
    sessionTimeoutSec: 60, // idle on layout choice etc
    thankYouSec: 12,
    sounds: true,
    volume: 0.7,
    flash: true,
    showKeyHints: true,
    showOperatorStatus: true,
  },
  sharing: {
    mode: 'qr', // none | qr
    port: 8080,
    host: 'auto', // auto | explicit IPv4 to put in QR codes
    showAllPhotos: false, // gallery index page with every session
    allowOriginalsDownload: false,
    wifiName: '', // hotspot / router network name shown under the QR code
    wifiPassword: '',
    wifiQr: true, // show a second QR that joins the Wi-Fi
    showWifiPassword: true,
  },
  system: {
    autoStartWithOS: false,
    preventSleep: true,
    watchdog: true,
  },
};

function hashPin(pin, salt) {
  return crypto.scryptSync(String(pin), salt, 32).toString('hex');
}

class Config extends EventEmitter {
  constructor(file) {
    super();
    this.file = file;
    const stored = readJsonSync(file, {});
    this.data = deepMerge(DEFAULTS, stored);
  }

  get() {
    return JSON.parse(JSON.stringify(this.data));
  }

  /** Settings safe to send to renderers (no PIN hash). */
  public() {
    const c = this.get();
    c.admin = { shortcut: c.admin.shortcut, pinIsDefault: !c.admin.pinHash };
    return c;
  }

  set(patch) {
    if (patch && patch.admin) delete patch.admin; // PIN only via setPin
    this.data = deepMerge(this.data, patch || {});
    this.save();
    this.emit('change', this.public());
    return this.public();
  }

  save() {
    writeFileAtomicSync(this.file, JSON.stringify(this.data, null, 2));
  }

  checkPin(pin) {
    const a = this.data.admin;
    if (!a.pinHash) return String(pin) === '1234';
    const h = hashPin(pin, a.pinSalt);
    return crypto.timingSafeEqual(Buffer.from(h, 'hex'), Buffer.from(a.pinHash, 'hex'));
  }

  setPin(pin) {
    if (!/^\d{4,8}$/.test(String(pin))) throw new Error('PIN must be 4-8 digits');
    const salt = crypto.randomBytes(16).toString('hex');
    this.data.admin.pinSalt = salt;
    this.data.admin.pinHash = hashPin(pin, salt);
    this.save();
  }
}

module.exports = { Config, DEFAULTS, defaultDataDir: (documents) => path.join(documents, 'PhotoBooth') };
