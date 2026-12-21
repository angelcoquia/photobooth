# Step 0: Hardware research and decisions

Short version of what I found, what I picked, and what still has to be checked with the real hardware
(see `HARDWARE-TESTS.md`).

## 1. Nikon D5000 on Windows

| Option | Capture | Download to PC | Live view | Verdict |
|---|---|---|---|---|
| **digiCamControl** (free, open source, Windows) | yes | yes | yes (USB) | **Chosen.** Mature Nikon PTP support and a local web API on port 5513 (`?slc=capture`, `liveview.jpg`, `?slc=get&param1=lastcaptured`). |
| Nikon SDK (official C++ SDK) | yes | yes | yes | Possible, but needs a native module and SDK registration. That's more moving parts and adds nothing for a booth. |
| libgphoto2 via WSL | yes | yes | yes | Not reliable on Windows: USB has to be passed into WSL (usbipd) and re-attached after every replug. Used natively on **macOS/Linux** instead. |
| Camera Control Pro 2 | yes | yes | yes | Paid, and has no API to control from another app. |

**Live view.** The D5000 supports USB live view (Nikon's Camera Control Pro 2 offers it, and digiCamControl uses the
same PTP live-view commands). Nikon DSLRs of this generation send small live-view JPEGs (about 640x424) at roughly
10-20 fps. That looks fine on a laptop or a 24" monitor and a bit soft on a large TV. I could not open
digiCamControl's camera compatibility page from here, so **D5000 live view through digiCamControl is hardware test #1**.

Known D5000 live-view caveats:
- Autofocus in live view is slow contrast-detect. The app leaves live view for each shot, so the camera uses its fast
  phase-detect AF (setting: *Leave live view to take each photo*, on by default). Better still: focus once, then switch the lens to **M**.
- Long live-view sessions warm the sensor and drain the battery. By default the app runs live view only during a
  session, not on the start screen.

**Fallback if USB live view is poor:** *Settings > Camera > Live preview source = A separate webcam*. A cheap 1080p
USB webcam taped next to the lens gives a smooth preview, and the photo is still taken by the D5000. Don't plan
on the D5000's HDMI port for live view.

## 2. Fujifilm X-A3 (backup camera)

| Option | Result |
|---|---|
| USB tethering | **Not supported.** The X-A3's USB port is for charging and file transfer only; it has no remote capture. |
| Fujifilm X Webcam utility | **Not supported.** The X-A3 is not on Fujifilm's X Webcam compatibility chart, which covers GFX, X-H1, X-T2/T3/T4, X-T30 (II), X-Pro2/3, X-S10, X-E4 and X100V. |
| Wi-Fi remote (Camera Remote app) | Phone-only, with no PC API. Not usable from a booth app. |
| **HDMI capture card** | **Recommended.** The X-A3 has a micro-HDMI port. A UVC capture card shows up in Windows as a webcam, and the app treats it like one: smooth preview, and each photo is a full-resolution frame from the video signal (1920x1080 ≈ 2 MP). |

Quality note: a 1080p frame is plenty for strips, grid and 3-up slots. For a full-bleed single 4x6 at 300 dpi it is
slightly under (1920 px of width for the 1800 px print, after cropping). It still prints well at 4x6.

Risk: on sister models (X-A5), owners report that some on-screen icons stay on the HDMI output even with the info
display turned off. Whether the X-A3 gives a clean HDMI picture is **hardware test #4**. If icons show, press DISP/BACK
until the minimum display appears, and zoom the slot (template *Zoom*) to crop them out.

**Simplest reliable option:** use the X-A3 through an HDMI capture card as "Fujifilm X-A3 via HDMI capture card".
The app detects a black or missing signal and shows it on screen.

## 3. Canon SELPHY printing on Windows

- **Driver:** install Canon's driver for your model (CP1300/CP1200/CP910 have Canon Windows drivers). The CP1500 on
  Windows 11 often installs through Microsoft's built-in IPP class driver. Users report that it works after
  removing and re-adding the printer and setting borderless in the advanced settings. Either way the printer appears
  in *Settings > Printer*.
- **Paper size:** SELPHY postcard paper is 100 x 148 mm. Drivers name it "Postcard", "Japanese Postcard" or
  "100x148mm". The app picks it automatically by its **dimensions**, so the exact name doesn't matter. You can also
  pick the paper name by hand.
- **Borderless:** set it once in Windows: *Printers & scanners > SELPHY > Printing preferences* (and
  *Printer properties > Advanced > Printing defaults*), Borders/Borderless = on. The default **GDI** engine prints
  with those defaults and draws the image across the full page bounds. The **XPS** engine requests
  `PageBorderless=Borderless` through a print ticket; try it if the GDI engine leaves white edges.
- **Silent printing:** a PowerShell helper (`src/main/printer/selphy.ps1`) uses .NET `PrintDocument` with
  `StandardPrintController`, so no dialog and no "Printing page 1" popup ever appears. The image is rotated to match
  the paper and cover-fitted. Scale and X/Y offset are adjustable for calibration.
- **Job status:** the helper watches the Windows spooler (`Win32_PrintJob`) until the job is gone, and reports printer
  problems from `Win32_Printer` (offline, no paper, door open, jammed). The SELPHY reports only some errors over USB, so
  the queue also waits a **minimum time per print** (55 s by default). That stops guests from queuing prints faster
  than the SELPHY can make them.
- **Consumables:** the postcard cassette holds **18 sheets**; one ink cassette makes **36 prints** (KP-108IN = 3 x 36).
  The app counts both and warns early.

## 4. Shopping list

Must have:
- **SELPHY paper:** Canon **KP-108IN** (108 postcards + 3 ink cassettes). Plan about 1 sheet per session plus about 10% for retakes/reprints.
  Bring at least one extra pack.
- **USB cable for the D5000** (spare, 1.8-3 m) and **for the SELPHY** (check the port: older models use Mini-B,
  newer ones USB-C). For runs over 3 m use an *active* USB extension, not a passive one.
- **Power strip / extension cord.**

Strongly recommended (no more battery swaps mid-event):
- **D5000 AC power:** Nikon **EP-5** power connector + **EH-5a/EH-5b** AC adapter (or a third-party EN-EL9 dummy
  battery kit).
- **X-A3 AC power:** Fujifilm **CP-W126** DC coupler + **AC-9VS** adapter (or a third-party NP-W126 dummy battery kit).
- A second **SELPHY postcard paper cassette** (PCP-CP400) so you can swap a full cassette in seconds.

Only if you use the X-A3:
- **HDMI capture card**, UVC/driverless, USB 3.0, 1080p (e.g. Elgato Cam Link 4K, or a generic MS2130-based card).
- **Micro-HDMI (Type D) to HDMI cable.**

Nice to have:
- A **1080p USB webcam** (live-view fallback for the D5000).
- A **travel router** (e.g. GL.iNet) for guest downloads. It is more dependable than Windows Mobile Hotspot when there's no internet.
- A **USB presenter / foot switch / big arcade button** that sends Space or Enter (set it under *Settings > Guest flow > Shutter keys*).
- A **powered USB hub** if the laptop is short on ports.

## Tech stack (chosen)

**Electron (Node.js) + plain HTML/CSS/JS**, with no front-end framework and no build step.
- Easy to style (it's just CSS) and fully themeable per event with CSS variables.
- Everything runs offline: fonts are bundled (`assets/fonts`), with no CDNs.
- No native modules to compile on Windows. Image compositing uses Chromium's canvas, printing uses the PowerShell/.NET
  built into Windows, and the camera uses digiCamControl over HTTP or getUserMedia for webcams and capture cards.
- One codebase for Windows (main target), macOS and Linux (gphoto2 + CUPS backends).
- Packaged with electron-builder into a Windows installer plus a portable .exe.

Sources: [Fujifilm X Webcam compatibility](https://fujifilm-x.com/global/support/compatibility/software/x-webcam/),
[digiCamControl web interface](https://www.digicamcontrol.com/doc/userguide/web),
[digiCamControl single command system](https://digicamcontrol.com/doc/userguide/singlecmd),
[Canon: printing from Windows (SELPHY)](https://cam.start.canon/en/P001/manual/html/UG-04_Print_PC_0050.html),
[Canon community: CP1500 4x6 from a computer](https://community.usa.canon.com/t5/Mobile-Compact-Printers/Selphy-CP1500-Won-t-Print-4-quot-x-6-quot-from-Computer/td-p/393552),
[X-A5 clean HDMI thread](https://www.fuji-x-forum.com/topic/9681-x-a5-clean-hdmi-problem),
[Microsoft Q&A: hotspot without internet](https://learn.microsoft.com/en-us/answers/questions/675210/turn-on-mobile-hotspot-without-any-internet-to-sta).
