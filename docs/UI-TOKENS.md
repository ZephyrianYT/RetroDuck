# RetroDuck UI reference (tokens + building blocks)

Use these for any new hub page, dialog or panel instead of new colors, sizes or layouts. Everything lives in
`public/style.css`; themes (`public/theme.js`, 🎨 Theme) only change the variables, so new UI follows every theme for free.

## Tokens (`:root`)

| Use | Variable |
| --- | --- |
| Page / card / raised background | `--bg`, `--surface`, `--surface-2` (optional `--bg-img`) |
| Borders, dividers | `--line` |
| Text / secondary text | `--text`, `--muted` (WCAG AA for small text) |
| Accent (primary buttons, highlights) and text on it | `--accent`, `--on-accent` |
| Good / bad (with tinted backgrounds) | `--ok`, `--bad`, `--bad-t` (accent tint: `--canary-t`) |
| Raw greys (prefer the roles above) | `--coal-950` … `--coal-50` |
| Corners | `--radius` (6px) |
| Fonts | `--font` (body), `--font-head` (headings, uppercase labels), `--mono` (codes, numbers) |

Never hard-code a color: a theme or the light/dark switch would leave it behind. The OBS overlay has its own set
(`public/obs-overlay.css`: `--u` sizing unit, `--accent`, `--ink`, `--panel`) because it scales with the video.

## Building blocks

| Need | Markup |
| --- | --- |
| Panel | `<section class="card"><div class="card-head"><h2>Title</h2><span class="spacer"></span>…</div>…</section>` |
| Buttons | `<button>`; `.primary` (one per area), `.small`, `.ghost` (quiet), `.icon` (square ✕ etc.); links styled as buttons: `<a class="btn">` |
| Row of controls | `.row` (wraps), `.row.nowrap`, `.row.end` (right-aligned); `.spacer` pushes the rest right; `.grow` takes the space |
| Toggle chips (filters) | `<label class="chip"><input type="checkbox"> Label</label>` |
| Tabs | `.tabs` with `<button role="tab" aria-selected>`; panels `role="tabpanel"` + `hidden` |
| Messages | `.msg` (info), `.msg.error`; small help text: `.small.muted` |
| Empty state | `<div class="empty"><div class="empty-title">…</div>…</div>` |
| Lists of items | `<ul class="list">` |
| Long names | `.trunc` (one line with …), `.trunc-inline` |
| Folding extras | `<details>` + `<summary>` (see `.host-more`, `.adv-card`, `.obs-sec`) |
| Numbered steps | `.host-step` (`<h3 class="host-step"><span>1</span> Title</h3>`) |
| Dialogs | `<dialog class="wide" aria-labelledby>`; open/close with `window.RH.UI.Modal.open(d)` / `.close(d)` |
| Pop-up notes | `window.RH.UI.toast(text, { kind: "ok" | "bad", ms })` |
| Busy buttons | `window.RH.UI.guard(button, async fn)` (disables while running) |

## Rules
- Mobile first: layouts must work at 375 px (`.grid` collapses below 860 px; check `@media (max-width: 560px)`).
- Text from players, chat or the network goes in with `textContent`, never `innerHTML` (CSP blocks inline scripts too).
- One primary button per area; less-used actions go in ☰ Menu (`.tb-more`) or a `<details>` fold.
- Keep IDs stable: `public/app.js` looks elements up by ID.
