# Appweaver brand assets

The Appweaver mark is the letter A folded from one ribbon, with a second ribbon woven through it as the crossbar.

## Files

| File                                 | Use                                                                  |
| ------------------------------------ | -------------------------------------------------------------------- |
| `appweaver-logo.svg`, `.png`         | The logo for a background that is not known, i.e. a README           |
| `logo/appweaver-logo-on-light.*`     | The logo on a white or light background, the preferred one           |
| `logo/appweaver-logo-on-dark.*`      | The logo on Deep space, or any dark background                       |
| `logo/appweaver-logo-mono-ink.svg`   | One color, for print and light backgrounds                           |
| `logo/appweaver-logo-mono-white.svg` | One color, on Neptune or a photo                                     |
| `mark/appweaver-mark*.{svg,png}`     | The mark alone, in the same four variants                            |
| `favicon/favicon.svg`, `.ico`        | The browser tab icon (`.ico` holds 16, 32 and 48 px)                 |
| `favicon/favicon-16.png`, `-32.png`  | The tab icon as PNG                                                  |
| `favicon/apple-touch-icon.png`       | 180 px, full bleed: iOS rounds the corners itself                    |
| `favicon/icon-192.png`, `-512.png`   | The icons of a web app manifest, and `icon.svg` their source         |
| `favicon/icon-maskable-512.png`      | The `maskable` icon of a web app manifest, the mark in its safe zone |

The favicons are drawn for small sizes: one color and wider gaps, so the weave stays visible at 16 px.

```html
<link rel="icon" href="/favicon.ico" sizes="48x48" />
<link rel="icon" href="/favicon.svg" type="image/svg+xml" />
<link rel="apple-touch-icon" href="/apple-touch-icon.png" />
```

## Colors

| Name       | Hex       | Use                                            |
| ---------- | --------- | ---------------------------------------------- |
| Deep space | `#0A1440` | Text, dark backgrounds                         |
| Neptune    | `#2B4FE0` | The primary color: links, buttons, the mark    |
| Triton     | `#6F9BFF` | The second ribbon of the mark, accents on dark |
| Ice        | `#C6D5FF` | Borders, quiet fills                           |
| Frost      | `#F3F6FC` | Page backgrounds                               |

White text on Neptune and Neptune text on white both pass WCAG AA (6.4:1). Triton and Ice never carry text on a light
background.

## Wordmark

Sora SemiBold (600), lowercase, tracked at -0.03 em. The logo files hold it as outlines, so they need no font. Sora is
licensed under the SIL Open Font License.

## Rules

- Keep clear space around the logo of at least the width of one leg of the A. The files already include it.
- The logo is at least 96 px wide, the mark at least 24 px. Below that, use the favicon.
- Use the files as they are: no recoloring, stretching, rotating, outlines or shadows.
- On a background that is neither light nor dark enough for the color logo, use a one-color variant.
