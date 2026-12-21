# PhotoBooth

Offline event photobooth for Windows 11 (also runs on macOS/Linux). It covers:

- a fullscreen guest kiosk, with a shutter on a keyboard key or a mouse click
- Nikon DSLR tethering through digiCamControl, an HDMI-capture fallback for the Fujifilm X-A3, a webcam, and a demo camera
- Canva-friendly PNG templates with a visual slot editor
- silent borderless printing on a Canon SELPHY with a print queue
- QR downloads over a local Wi-Fi hotspot
- a hidden PIN-protected admin panel
- crash recovery

**Other docs:**
- [Pre-event checklist](docs/PRE-EVENT-CHECKLIST.md)
- [Canva template guide](docs/CANVA-TEMPLATE-GUIDE.md)
- [Still needs a hardware test](docs/HARDWARE-TESTS.md)
- [Research notes and shopping list](docs/RESEARCH.md)

In the app, *Admin > Help > Open guides* opens these files.

---

## 1. Install on Windows

### From source (works today)
1. Install **Node.js 20 LTS or newer** from nodejs.org.
2. Download this repository (green *Code* button > Download ZIP) and unzip it, e.g. to `C:\PhotoBooth`.
3. Open *Terminal* in that folder and run:
   ```bash
   npm install
   ```
4. Try it in demo mode. A fake camera is used and prints become JPG files:
   ```bash
   npm run demo
   ```
5. Run it for real (fullscreen kiosk):
   ```bash
   npm start
   ```

### As an installer
```bash
npm run dist
```
This builds `dist\PhotoBooth Setup x.y.z.exe` (installer) and a portable `.exe`. Windows SmartScreen will warn the first time because the app isn't code-signed. Click *More info > Run anyway*.

### First start
- The admin panel opens with **Ctrl+Shift+A**. The default PIN is **1234**; change it in *Settings > System*.
- Run the setup in this order:
  1. *Event setup*: create the event (name, date, hashtag), pick the **package layout** (see below), theme and logo.
  2. *Settings > Camera*.
  3. *Settings > Printer*.
  4. *Settings > Display*.
  5. *Dashboard > Go live*.
- To autostart at Windows login, use *Settings > System > Start PhotoBooth when Windows starts*.

---

## 2. Connecting the cameras

### Nikon D5000 (main camera), via digiCamControl
The D5000 is controlled over USB by **digiCamControl** (free, Windows only). PhotoBooth talks to its built-in web server.

1. Install digiCamControl from **digicamcontrol.com**. Use the stable 2.1.x version.
2. Start digiCamControl once. Go to *File > Settings > Webserver*, tick **Use web server** (port **5513**), then restart it.
3. Connect the D5000 with its USB cable and switch it on. The camera's name appears in digiCamControl's title bar.
4. Camera settings:
   - Image quality: **JPEG Fine, Large** (not RAW or RAW+JPEG).
   - Mode: **M**, or P with flash.
   - Lens focus switch: **M** after focusing on the spot where guests stand.
   - *Setup > Auto off timers*: **Long**.
   - Image review: off.
5. In PhotoBooth: *Settings > Camera > Camera = Nikon DSLR (digiCamControl)*.
   - Tick *Start digiCamControl automatically* and set the path to `digiCamControl\CameraControl.exe`. It's usually `C:\Program Files (x86)\digiCamControl\CameraControl.exe`.
   - Press **Start test preview**.
6. **Live view:** the D5000's live view over USB is low resolution (about 640x426) and may stutter. If it isn't good enough, set *Live preview source = A separate webcam* and place a USB webcam beside the camera. Guests see the webcam; the photos still come from the Nikon.
7. **Battery:** if digiCamControl reports the battery level, the dashboard shows it and warns below 25% (setting). Either way, swap batteries as in the checklist.

If the camera disconnects (battery swap, cable), PhotoBooth keeps retrying. The guest screen shows "One moment…", and the booth continues on its own once the camera is back.

### Fujifilm X-A3 (backup), via an HDMI capture card
The X-A3 has no USB tethering on Windows and isn't supported by Fujifilm X Webcam. So it's used as a **video source**:

1. Buy a **USB 3.0 HDMI capture card (UVC, 1080p)**. Any "USB 3.0 HDMI video capture" stick is fine: Elgato Cam Link 4K, or a generic MS2130-based one. No driver is needed. Also buy a **micro-HDMI to HDMI cable**.
2. Camera settings:
   - *Auto power off*: **OFF**.
   - *HDMI output info display*: **OFF** (clean output). If icons still show, press DISP/BACK until the screen is clean.
   - Use a fresh battery, or a dummy battery if you get one.
3. Plug the card into a **blue USB 3 port**.
4. In PhotoBooth: *Settings > Camera > Camera = Fujifilm X-A3 via HDMI capture*, then pick the capture device and **1920x1080**.

Photos are frames grabbed from the HDMI video: 1920x1080, about 2 MP. That's sharp enough for 4x6 prints, though softer than the Nikon. If the HDMI signal goes black (the camera slept), the booth reports the camera as disconnected until the picture returns.

### Webcam
*Settings > Camera > Camera = Webcam*, then pick the device. Good for testing, or as a last-resort backup.

### Do I need an HDMI capture card?
- **For the D5000: no.** It works over USB.
- **For the X-A3 backup: yes.** A USB 3.0 UVC HDMI capture card, about $15–130.

---

## 3. Printer setup (Canon SELPHY CP1300 / CP1500 / CP910)

1. Install the driver:
   - **CP1300 / CP910:** use the Canon driver from canon.com (*Support > SELPHY > your model > Drivers*).
   - **CP1500:** Windows 11 usually installs it automatically over USB (built-in driver).
2. Connect the SELPHY by **USB** and switch it on. Load **KP-108IN** postcard paper (100 x 148 mm) and the ink.
3. Windows *Settings > Bluetooth & devices > Printers > SELPHY > Printing preferences*:
   - Paper size: **Postcard / 100x148mm**. On the CP1500 it may be called "Japanese Postcard".
   - **Borders: Borderless**.
   - Save, then also set the same in *Printer properties > Advanced > Printing defaults*.
4. In PhotoBooth, *Settings > Printer*:
   - Printer: pick the SELPHY from the list.
   - Paper size: **Auto**. It finds the 100x148 mm size. Choose by hand if the log says it couldn't.
   - Borderless: on. Engine: **GDI**. Switch to **XPS** only if GDI leaves white borders.
5. Press **Test print**. It prints a calibration grid.
   - Even edges on all sides: done.
   - White edge on one side: use *Shift X/Y (mm)*.
   - White edges all round: raise *Scale %* to 102–104.
6. The SELPHY takes about **50–60 s** per print. The queue never sends a second job while one is printing, and guests see their place in the queue.

**Counters:** the SELPHY doesn't report paper or ink over USB, so PhotoBooth counts them: tray 18 sheets, ink 36 prints, and the event stock. After you refill, click **Tray refilled / New ink cassette** in the Dashboard.

---

## 4. Hotspot setup (guest QR downloads)

After a session, the guest sees a QR code. It opens their photo from the laptop over Wi-Fi. No internet is needed.

### Windows Mobile Hotspot
1. *Settings > Network & internet > Mobile hotspot*.
2. *Properties > Edit*: network name (e.g. `PhotoBooth`), password (8+ characters), band **2.4 GHz** (works with every phone).
3. Turn on **Mobile hotspot**. Set *Power saving* **off**, so it doesn't switch off when no one is connected.
4. In PhotoBooth, *Settings > Sharing*:
   - Mode = **QR code**.
   - Enter the same Wi-Fi name and password. Guests then get a second "Join Wi-Fi" QR.
5. The gallery runs at `http://192.168.137.1:8080`. Allow it through the firewall. Run this once in *Terminal (Admin)*:
   ```bash
   netsh advfirewall firewall add rule name="PhotoBooth gallery" dir=in action=allow protocol=TCP localport=8080
   ```
6. Test with your phone: scan the Wi-Fi QR, then the photo QR.

### Hotspot without internet
Windows sometimes refuses to start Mobile Hotspot when the laptop has no internet connection. Options:
- **Easiest:** start the hotspot while you're still on internet (venue Wi-Fi or a phone hotspot over USB). It keeps running after the internet goes away.
- **Loopback trick:**
  1. Open *Device Manager > Action > Add legacy hardware*.
  2. Add *Network adapters > Microsoft > Microsoft KM-TEST Loopback Adapter*.
  3. In *Mobile hotspot*, choose "Share my internet connection from" = that adapter.
- **Most reliable:** a small **travel router** (e.g. GL.iNet Mango/Opal, about $25). Plug the laptop in by Ethernet, or join its Wi-Fi. In *Settings > Sharing*, set the address to the laptop's IP on that network (the list shows all addresses).

Phones may say "no internet" on the hotspot. Tell guests to **stay connected** (Android: "Keep Wi-Fi connection").

---

## 5. Using the booth

- **Guest flow:**
  1. Start screen: press Space or Enter.
  2. *Only for 3- or 4-photo packages with 2+ layouts on:* "Choose your layout" (arrows or 1-4, then Space).
  3. Countdown and photos.
  4. Review: **R** to retake, **Space** to print.
  5. "Done" screen with QR codes.
  6. Back to the start screen.
- **Package layout** (*Event setup > 2*): choose **Photos per print** as booked by the client.
  - **1 or 2 photos:** pick one layout. Guests never choose.
  - **3 or 4 photos:** click every layout guests may pick from (e.g. Photo Strips + 3-Up). One layout on means no choice screen. All options have the same number of photos, so the package is always respected.
- **Admin** (Ctrl+Shift+A, PIN):
  - **Dashboard:** status, print queue, paper/ink, go live / pause.
  - **Event setup:** wizard.
  - **Templates:** editor. Includes **Custom: blank sheet**, where you type each photo's position and size in millimetres on the 148 x 100 mm paper.
  - **Gallery:** reprint, rebuild, delete, ZIP export.
  - **Settings**.
  - **Help:** logs, guides.
- **Pause:** *Dashboard > Pause booth* shows "Back in a moment" to guests.

### Where things are saved
`Documents\PhotoBooth\`:

| Folder | Contents |
|---|---|
| `Events\<event>\<date>_session###\` | `shot1.jpg`… originals (retakes kept as `shot1_take2.jpg`), `final.jpg` composite, `print.jpg`, `session.json` |
| `Templates\` | your templates (PNG + JSON) |
| `Logs\` | `booth-YYYY-MM-DD.log` (send this to me if something goes wrong) |
| `PrintToFile\` | demo-mode "prints" |
| `Trash\` | deleted sessions (recoverable) |

Change the location in *Settings > System > Data folder*.

### Reliability features
- Every photo is written to disk as soon as it's taken (atomic write, then rename).
- **Crash recovery:** a watchdog restarts the app within seconds, straight back into the live event. If it crashes 5 times in 5 minutes, it stops and leaves a note in `restarts.log`.
- Interrupted prints are marked *interrupted*, not silently reprinted. Reprint them from the Dashboard.
- Sleep and screensaver are blocked while the app runs.
- **Kiosk limits:** guests can't close the app with Alt+F4, Esc or Ctrl+W. Windows itself still owns Ctrl+Alt+Del, the Windows key and Alt+Tab.
  - For an unattended booth, keep the keyboard out of reach and use a remote or foot pedal mapped to Space or Enter.
  - Or use Windows **Assigned Access** (kiosk mode) with a separate local account.

---

## 6. Troubleshooting

| Problem | Fix |
|---|---|
| "Camera not connected" (Nikon) | Is digiCamControl running, with the web server on? Is the camera on? Try a different USB cable or port. Click *Dashboard > Reconnect*. |
| Photo takes long / "did not deliver" | Set the camera to JPEG (not RAW). Focus switch to M. In digiCamControl, the save location must be the PC. |
| Live view laggy | Use *Live preview source = separate webcam*, or lower *Live view frames per second* to 10. |
| White borders on prints | Borderless in Windows printing preferences **and** printing defaults. Try engine XPS. Raise Scale to 103%. |
| Wrong paper size / squashed | *Settings > Printer > Paper size*: pick the 100x148 / postcard entry. |
| Phones can't open the QR link | Is the phone on the booth Wi-Fi? Add the firewall rule. Check the address in *Settings > Sharing*. |
| App closed itself | It should restart on its own. Check `Logs\` and `restarts.log`. |

## 7. Development

```bash
npm test
```
Runs the unit tests (storage, templates, print queue, gallery server, digiCamControl driver against a fake server).

```bash
npm run test:e2e
```
Runs the full guest and admin flow in Electron. Linux needs `xvfb-run -a`. Screenshots go to `test-output/`.

```bash
npm run assets
```
Regenerates the starter templates, sizing guides and icon.

**Stack:** Electron, with plain HTML/CSS/JS modules and no build step.

**Project structure:**
- `src/main/`:
  - `camera/`: drivers
  - `printer/`: `selphy.ps1` and the queue
  - `sharing/`
  - `templates.js`, `events.js`
  - `watchdog.js`
  - `main.js`
- `src/renderer/`:
  - `guest/`: kiosk UI
  - `admin/`
  - `shared/compositor.js`: canvas compositing and slot detection
- `assets/`: fonts (OFL), starter templates, sizing guides

Cloud upload isn't built. `src/main/sharing/index.js` has a provider interface and an `UploadQueue`, ready for it.
