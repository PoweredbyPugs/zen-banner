# Zen Banner

Quiet banner images for Obsidian notes, straight from your vault. No accounts, no network, no extras.

## Use

- **Choose banner image** (command, or right-click a note) opens every image, GIF and video in your banner folder in one searchable grid. Anything that moves is marked with a play badge; videos loop silently as banners.
- **Open banner panel** opens a panel you can dock anywhere. Drag on the image to set the focal point; sliders set height, content start, zoom, fade, transparency and corners. Changes show live and save to the note. Double-click a label to reset it.
- **Remove banner** clears the banner and its adjustments from the note.

## Metadata

A banner can live in a property or in an inline field. Both key names are set in settings (default `banner`).

```yaml
---
banner: "[[mountains.jpg]]"
banner-y: 30
---
```

```
fill:: [[mountains.jpg]]
fill-y:: 30
```

| Field | Meaning | Range |
|---|---|---|
| `<key>` | the image, GIF or video (mp4, webm, m4v, mov, ogv): `[[link]]`, a vault path, or an http(s) URL | |
| `<key>-x`, `<key>-y` | focal point | 0–100 |
| `<key>-height` | banner height, px | 80–800 |
| `<key>-start` | where the note content begins, px | 0–800 |
| `<key>-zoom` | zoom, % | 100–300 |
| `<key>-fade` | how much of the banner fades out, % | 0–100 |
| `<key>-transparency` | how see-through the whole banner is, % | 0–100 |
| `<key>-radius` | corner radius, px | 0–48 |

If a note has both, the property wins. Adjustments are saved next to the image. Notes written for Pixel Banner (`banner`, `banner-x/y`, `banner-height`, `banner-fade`, `banner-radius`, `content-start`) display as they are.

## Install

Download `main.js`, `manifest.json` and `styles.css` from the [latest release](https://github.com/PoweredbyPugs/zen-banner/releases/latest), put them in `<your vault>/.obsidian/plugins/zen-banner/`, then enable Zen Banner under Settings → Community plugins.

With [BRAT](https://github.com/TfTHacker/obsidian42-brat) you can instead add `PoweredbyPugs/zen-banner` as a beta plugin and it installs and updates itself.

`main.js` is built from the source here, so it is attached to releases rather than kept in the repository.

## Build

```bash
npm install
npm run build     # → dist/zen-banner/
npm run deploy    # build, then copy into a vault's plugin folder
```

`deploy` needs to know where your vault is. Either pass the path, `node deploy.mjs /path/to/vault/.obsidian/plugins/zen-banner`, or save it once in a file named `.deploy-target` (gitignored) and `npm run deploy` will use it. It never touches `data.json`.

## License

MIT

## Credit

A from-scratch rewrite inspired by [Pixel Banner](https://github.com/jparkerweb/pixel-banner) by Justin Parker.
