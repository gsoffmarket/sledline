# Design

The visual system is adapted from Refero's [Factory](https://styles.refero.design/style/13d6fc89-eba2-4724-ac37-20f4f2e5efec) style. It is a near-black control surface where the only bright object is the thing that matters. The tokens are renamed for the domain and live in `src/app/globals.css`.

## Tokens and measured contrast

Ratios are WCAG 2.x contrast against the surface named, computed from the hex values.

| Token | Value | Use | Contrast |
| --- | --- | --- | --- |
| `--canvas` | `#101010` | page background | |
| `--raised` | `#1d1a18` | inputs, hairline dividers | |
| `--hairline` | `#3d3a39` | borders, ghost outlines | |
| `--text` | `#eeeeee` | primary text | 16.4:1 on canvas, 14.9:1 on raised |
| `--text-subtle` | `#b8b3b0` | labels, secondary copy | 9.2:1 on canvas, 8.3:1 on raised |
| `--text-muted` | `#8a8380` | tertiary copy, placeholders | 5.1:1 on canvas, 4.7:1 on raised |
| `--liquidated` | `#ee6018` | the accent: Phoenix liquidated something; focus ring | 5.7:1 on canvas |
| `--survives` | `#a0ca92` | the word "Survives" | 10.3:1 on canvas |
| `--card` / `--card-text` | `#eeeeee` / `#101010` | the fix callout | 16.4:1 |

The accent fails on the light card (2.9:1), so there it appears only as the decorative status dot, never as text.

## Decisions

- **One accent, one meaning.** Orange means Phoenix liquidated something, and it doubles as the focus ring. Green is never decoration; it always sits beside the word "Survives".
- **Dark canvas.** Traders check this in the evening before the Friday close, often next to a trading terminal.
- **Type.** Geist 400 for everything, with tight display tracking (-0.04em at 72px). Geist Mono, 12px uppercase, for labels, tickers and the fork label.
- **Shape.** 3px controls and 10px cards, hairline borders, and no shadows.
- **Motion.** One loop, the progress bar while a fork run is working. It is removed under `prefers-reduced-motion`.
- **Fonts.** Geist and Geist Mono ship through the `geist` package (SIL OFL 1.1).
