# Oshi brand mark

The Oshi mark is a bold geometric **O** with a **chevron dropping into it**:
the O is the container (your library), the chevron is the "drop it in / save
here" gesture from PRD §1.3. The pink chevron is the one accent; everything
else is navy or white.

## Files

All SVGs are outlined (no fonts, strokes or masks), so they open the same in
Figma, browsers, `react-native-svg` and print.

| File | Use on |
|------|--------|
| `oshi-mark.svg` | Light backgrounds. Navy O, pink chevron. |
| `oshi-mark-reverse.svg` | Dark/navy backgrounds. White O, pink chevron. |
| `oshi-mark-mono.svg` | One-colour uses (stamps, embossing, single-ink print). |
| `oshi-wordmark.svg` | "Oshi" lettering on light backgrounds. The mark is the O; "shi" is Sora Bold, outlined. |
| `oshi-wordmark-reverse.svg` | "Oshi" lettering on dark backgrounds. |
| `oshi-app-icon.svg` | 1024×1024 master for the app icon (navy tile). |

Rendered app assets live in `../images/`:

| File | Size | Notes |
|------|------|-------|
| `icon.png` | 1024×1024 | iOS/Expo app icon. Opaque (no alpha), square corners: iOS rounds them itself. |
| `adaptive-icon.png` | 1024×1024 | Android adaptive foreground, transparent; sits on `#1A1A2E` (set in `app.json`). Mark kept inside the safe zone so circle/squircle masks never clip it. |
| `splash.png` | 1024×1024 | White wordmark, transparent, centred on the `#1A1A2E` splash background. |
| `notification-icon.png` | 96×96 | Android notification small icon: white silhouette on transparent, as Android requires. |

## Colours

| Token | Hex | Role in the logo |
|-------|-----|------------------|
| `primary` (navy) | `#1A1A2E` | The O on light backgrounds; the icon tile. |
| `accent` (pink) | `#E94560` | The chevron. Always pink, on any background. |
| White | `#FFFFFF` | The O on navy. |

## Usage

- **Clear space:** keep at least the chevron's stroke width (about 1/5 of the
  mark's width) clear on every side.
- **Minimum size:** 20 px for the mark; 64 px wide for the wordmark.
- **Don't** recolour the chevron, rotate the mark, add effects or gradients,
  close the gap between the chevron and the O, or retype the wordmark in a
  different font.
