# Still needs a hardware test

Everything below is built, and it works in demo mode and in automated tests (including a fake digiCamControl server). It has **not** been run on the real devices,
because the build machine had no camera, printer or Windows. Run these once at the studio and note the results.

| # | What to test | How | What "good" looks like | If it fails |
|---|---|---|---|---|
| 1 | **D5000 live view via digiCamControl** | Camera = Nikon, Settings > Camera > Start test preview | Smooth preview (≥10 fps) on the test box and the guest screen | Set *Live preview source = A separate webcam* (fallback) and send me the log |
| 2 | **D5000 capture + download** | Run 3 sessions | Each photo arrives in 1-4 s, JPEG in the session folder, no "did not deliver" messages | Check that digiCamControl saves to the PC (not "camera only"), JPEG Fine L, focus in MF |
| 3 | **D5000 battery level** | Dashboard > Camera | Battery % shown and the low warning appears below 25% | If "not reported": digiCamControl doesn't expose it. Rely on the checklist swap reminders |
| 4 | **X-A3 HDMI output** | Capture card + Camera = Fujifilm X-A3 via HDMI | Clean picture (no icons), no black screen after a minute | Press DISP/BACK for minimal display; turn auto power-off OFF; crop with slot zoom |
| 5 | **Capture card resolution** | Settings > Camera > Video resolution 1920x1080 | Saved shot1.jpg is 1920x1080 | Try another USB 3 port; some cards only give 1080p over USB 3 |
| 6 | **SELPHY driver + paper size auto-pick** | Settings > Printer > pick SELPHY; open the "Paper size" list | A 100x148 mm postcard size is listed; the log says "Paper: …" | Pick the postcard name by hand in the Paper size list |
| 7 | **Borderless print** | Test print (calibration grid) | The red 0-1 mm border is cut evenly on all 4 sides, no white edges | Set Borderless in Windows *Printing preferences* **and** *Advanced > Printing defaults*; or switch Engine to XPS; fine-tune Scale/Shift |
| 8 | **Orientation** | Print a landscape layout and the strips | Image fills the postcard, not rotated wrongly or squashed | Tell me which way it's off (one setting to flip) |
| 9 | **Silent printing** | Print from a guest session in kiosk mode | No Windows dialog or popup appears on the guest screen | Send the log; the driver may show its own status monitor (disable it in the driver) |
| 10 | **Print status / busy guard** | Print 3 sessions quickly | Queue shows 1 printing + 2 waiting; guests see "you're #2"; prints come out one by one | Adjust *Seconds per print* |
| 11 | **Paper out / ink out errors** | Start a print with an empty tray | Dashboard shows the printer problem; the job resumes after refilling | If not reported: the SELPHY driver doesn't expose it over USB. Rely on the tray counter |
| 12 | **Windows Mobile Hotspot with no internet** | Unplug Ethernet / turn off Wi-Fi, start the hotspot | Hotspot starts; phone joins via the QR; photo downloads | Use the loopback-adapter workaround (README) or a travel router |
| 13 | **Firewall** | First phone download | Page opens on the phone | Add the firewall rule from the README |
| 14 | **Kiosk on the external monitor** | Settings > Display > guest = TV/monitor | Guest UI fullscreen on the TV, admin opens on the laptop | Use *Identify displays*; make sure Windows *Display settings* is set to **Extend** |
| 15 | **Crash recovery on Windows** | Task Manager > End task on PhotoBooth while live | App restarts by itself within a few seconds, straight into the live event | Make sure *Settings > System > Restart automatically after a crash* is on |
| 16 | **Sleep prevention** | Leave the booth idle on the start screen for 30+ min | Screen stays on | Also set Windows power settings to "Never" (checklist) |
