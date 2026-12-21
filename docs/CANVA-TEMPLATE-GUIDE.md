# Designing templates in Canva

The booth prints on **4x6 in (100 x 148 mm) postcard paper**. A template is a **PNG overlay** with transparent
"holes" where the photos go, plus a small JSON file with the slot positions (the app writes this for you).

## 1. Start from the right size

| Layout | Canva custom size | Notes |
|---|---|---|
| Single, Grid 2x2, 3-Up | **1800 x 1200 px** (landscape) | 4x6 at 300 dpi |
| 2x6 strips (two per sheet) | **1200 x 1800 px** (portrait) | design both strips; the sheet is cut down the middle |
| Any portrait design | **1200 x 1800 px** | |

Bigger is fine if it keeps the **3:2** shape (e.g. 3600 x 2400). Smaller prints soft, and the app warns about it.

## 2. Use the sizing guides

In the app: *Admin > Templates > Canva sizing guides* opens a folder with PNGs (also in `assets/sizing-guides/`):
- `guide-single-1800x1200.png`, `guide-grid-…`, `guide-threeup-…`, `guide-strips-1200x1800.png` (3-photo strips), `guide-strips4-1200x1800.png` (4-photo strips): the coloured
  boxes are the photo areas of the starter templates (pixel sizes and positions are written on them).
- `blank-landscape-1800x1200.png`, `blank-portrait-1200x1800.png`: just the safe zone.

In Canva: upload the guide, drop it on the page, set it to fill the page, **lock it**, design on top of it,
then **delete it before exporting**.

**Safe zone:** keep text and logos at least **3 mm (≈ 35 px)** inside the edge (red dashed line). Borderless
printing crops a little at each edge.

You can also start from a starter template's overlay (`assets/starter-templates/<name>/overlay.png`) and restyle it.

## 3. Make the photo areas transparent

The photo areas must be **fully transparent** in the exported PNG:
- Build the background from shapes/frames *around* the photo areas, **or**
- use a full-page background and place **transparent-looking frames**: in Canva the easy way is to design
  the background as separate rectangles (top band, side bars, gaps) and leave the photo areas empty.
- Leave the page background **empty/transparent** where photos go (Canva: background colour "transparent" is only
  available with **"Transparent background"** ticked on export, which needs Canva Pro).

Tip: photo areas should be **simple rectangles** (the app detects their bounding box). Rounded corners are fine:
set *Corner radius* on the slot in the editor so the photo matches.

Photos are cropped to fill each area ("cover"). A 3:2 area keeps the whole photo; tall or square areas crop the
sides. The **focus** sliders in the editor choose which part stays.

## 4. Export

*Share > Download > PNG*, tick **Transparent background**, size 1x (1800 x 1200 / 1200 x 1800).
Don't tick "Compress file".

## 5. Import into the booth

*Admin > Templates > Import PNG / JSON…* > pick the PNG.
- The app finds the transparent areas and makes them **photo slots**, numbered left-to-right, top-to-bottom.
- On a portrait sheet with two identical strips, both strips get the same photo numbers (1-2-3 / 1-2-3) and a cut line.
- Check the slot numbers and drag/resize if needed. Set *Layer = Above overlay* if a photo should sit on top of
  the design (e.g. a polaroid-style tilted photo, using *Rotation*).
- Add text: **+ Text** > Event name / Date / Hashtag / Custom. Font and colour come from the event theme unless you
  untick "Use event print font/colour". Leave text **out** of the Canva design if you want to reuse the template for many
  events; the booth fills in the name and date.
- **Preview print**, then **Save**.

## 6. Reuse and share

*Export* writes `<name>.json` + `<name>.png` to a folder. To move a template to another laptop, use *Import* and select
**both files**. Templates are stored in `Documents/PhotoBooth/Templates/`.

## Checklist for a good template
- [ ] 1800 x 1200 or 1200 x 1800 px (or a bigger 3:2 size)
- [ ] Photo areas transparent, rectangular, at least ~500 px on the short side
- [ ] Text and logos ≥ 35 px from the edges
- [ ] No important details within 3 mm of the strip cut line
- [ ] Exported as PNG with transparent background
- [ ] Previewed and test-printed on the SELPHY
