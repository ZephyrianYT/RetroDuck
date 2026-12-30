# RetroDuck + OBS

This is a guide to streaming RetroDuck with OBS Studio: capturing the game, adding the *Now playing / Up next* overlay, styling it, and fixing it when it breaks.

For Streamer Mode itself (waiting room, seat rotation, viewer effects), see [README-ADVANCED.md → Streamer Mode](../README-ADVANCED.md#streamer-mode).

> **New in 0.5.6: the 🎬 Overlay Studio.** ☰ → 📺 OBS overlay now opens the Studio (one browser tab on the hub's
> own computer) instead of the old dialog; everything this guide calls "the dialog" lives in the Studio's panels now.
> - **One window for the whole stream:** the game, the overlay, up to 2 cameras and up to 3 web layers (alerts, events,
>   chat) on one 1920 × 1080 stage. Edit mode (drag, resize) and Play mode (F8). In OBS add one **Browser** source with
>   the Studio's link at 1920 × 1080 (or use **Window Capture** on the Studio tab); `transparent=1` makes it see-through.
> - **Scenes:** 🎮 Game night, 🔀 Shuffle / chairs, ⏱ Speedrun, 🎲 Chat chaos, 📽 Projector, 🎨 Custom, and up to 12
>   💾 saved layouts. **🚀 Push to live** sends your edits to OBS; until then OBS keeps the last pushed layout.
> - **First-run wizard:** your Twitch / YouTube channel, a chat-box link, **blocked words** (names with one show as
>   "Player 2", "Viewer 1"… on stream), a check that viewers can reach the join QR, and where the QR goes.
>   Profile → ↺ Reset & run setup wizard runs it again.
> - **Join QR:** drag it on the stage (it snaps to corners and never covers the game), at least 110 px at 1080p.
>   **Lobby-only** shows it before the game; **Persistent** keeps a small badge in game while a seat is open.
> - **📡 Second PC** (off by default): a read-only link for OBS on another computer on your home network. It gets the
>   overlay **and the game's picture and sound** straight from the gaming PC: no capture card. At most 2 second PCs;
>   about 20 Mbps on a home network. When the game stops, a standby card shows instead of black.
> - **🎬 Scene director:** switches lobby / loading / in game / intermission by itself.
> - **🖼 Bezels:** put your own Bezel Project packs in a `bezels/` folder in the RetroDuck folder; they're used first.
> - **❓ How it works** in the Studio: the OBS link, one-PC and two-PC checklists, and a fake player join to test pop-ups.
>
> **Also new:**
> - **🎛 Control dock** (dialog → *Control dock for OBS*): add it in OBS under **Docks → Custom Browser Docks**. Timer
>   (Space start/pause, Enter split, Backspace undo, R twice to reset), **Rotate seats now**, every effect as a free button,
>   seats + up next, and your chat to read, all off the stream canvas. It has its own key because it can act: never put
>   the dock URL in a Browser Source. **New link** in the dialog renews both keys.
> - **🎮 Controller display** (`inputs=1`, on in the Speedrun preset): every seat's buttons and stick, live, sent by your
>   lobby page over the game connection.
> - **Looks** for the game picture: `look=sharp` (crisp pixels) or `look=crt` (scanlines + vignette).
> - **Vertical layout** (`layout=vertical`, source 1080 × 1920) for Shorts / TikTok or Aitum Vertical's canvas.
> - **Game and overlay as two sources**: source 1 is only the game, source 2 the overlay without video. Put
>   **obs-shaderfilter** (CRT, rounded corners) or **Source Record** on the game source only, so text stays sharp and VODs
>   stay clean. **Source Clone** reuses that game source in other scenes without a second connection.
> - **Move Transition**: copy two layouts (e.g. Corner for play, Full frame for the lobby) into two scenes and let Move
>   animate between them. **Advanced Scene Switcher** can switch scenes by the hub window's title (it names the game
>   while you play). Install plugins from obsproject.com or the author's GitHub, for your OBS version.
>
> **Newest: one Browser Source for everything (game + overlay + chat + clock).** The 📺 OBS overlay now carries **the game
> itself**: host a lobby from this computer and the game appears in the overlay by itself, for every console (browser
> cores, native emulators after you press *Share the window*, Android, shuffles; in a race, your own run). No Window
> Capture needed. Tick **Control audio via OBS** on the source to get the game's sound as its own mixer channel (and drop
> any Desktop Audio capture of the game, or you'll hear it twice). Picture effects (Upside down, Mirror…) are applied to
> the overlay's game too, with a banner saying who fired them.
>
> - **Presets:** 🎮 Game night, 🔀 Shuffle / chairs (big seat-rotation countdown + shuffle progress), ⏱ Speedrun (game +
>   timer + splits), 🎲 Chat chaos (frame with your chat inside). Layouts: Corner, Bottom bar, Full frame, **Game only**.
> - **🌐 Web layers** (0.5.5, Studio → *Custom*): up to 3 links from your streaming service (alerts box, chat widget,
>   goal bar) placed on the overlay like the PNG pictures. Only public `https://` links; the overlay allows just those sites.
> - **⏱ Speedrun timer** in the dialog: Start, Split, Pause, Undo split, Finish, Reset. Race lobbies show their own
>   hub-stamped race clock and finishers.
> - **💬 Twitch chat** (dialog → *Chat on stream*): type your channel name. RetroDuck reads chat **anonymously and
>   read-only** (no login, no token, it can never post) and shows it as plain text in the overlay's chat box.
>   **Chat commands:** `!flip !mirror !gray !negative !tiny !invert !swap !freeze !fast !slow !pause !rewind` (only the ones
>   you tick), `!points`, `!fx` (lists them). Chatters start with 3 points, get +1 per minute while they're chatting, and
>   **bits** add points (10 bits = 1 by default). Mods and you fire for free. Limits: 1 command per person per 1.5 s,
>   1 effect per person per 8 s, plus each effect's own cooldown; effects only go to the game hosted from this PC while it runs.
> - **▶ YouTube chat** (same section): type your **@handle**, channel link or the live video's link. YouTube has no
>   anonymous chat feed, so the hub reads the public chat the way youtube.com's own chat box does (no login, no API key,
>   it can never post), from this PC only, every 1.5–5 s. Lines show with a red ▶. The same commands and points work;
>   a **Super Chat / Super Sticker** adds 5 points. Messages already in the chat when it connects are shown but can't fire
>   commands. Not live yet? It checks once a minute. It's unofficial: if YouTube changes its page, the status says so
>   until RetroDuck is updated. Twitch and YouTube can both be on at once (simulcasts).
> - **What shows on stream:** messages your mods delete, and everything from someone they time out or ban, disappear from the overlay and the dock too (Twitch and YouTube). Links show as 🔗 unless you tick *Show links*. *Hide messages with these words* (up to 100 words or phrases, any case, also in fancy Unicode letters) hides matching names and messages, and they can't run commands. The hub's own lines carry a **HUB** badge no chatter can get.
> - **🎁 Channel-point rewards:** make a reward with *Require viewer to enter text* ticked, pick an effect, press **Link**,
>   and redeem it once: from then on that reward fires that effect (free, they paid channel points).
> - New URL options: `layout=game`, `video=0` (no game picture), `audio=0`, `fit=cover`, `chatbox=0`, `clock=0`.
> - **Keep the hub's browser window visible** (it can be behind OBS, not minimized): Chrome stops drawing games in
>   minimized windows and background tabs, which freezes both your guests' stream and the overlay.
>
> **New: the 📺 OBS overlay.** In the hub, open **☰ → 📺 OBS overlay** (or *Set up the OBS overlay…* under Streamer Mode)
> on the hub's own computer. Pick **Corner**, **Bottom bar** or **Full frame** (with transparent holes for your camera and
> chat), see a live preview, and press **Copy**. In OBS add a **Browser** source with that URL at **1920 × 1080** (720p
> works too), and tick **Shutdown source when not visible** and **Refresh browser when scene becomes active**. It updates
> the moment something changes (no polling), shows pop-ups for joins, game changes, save states and RetroAchievements
> unlocks (`mute=1` for no sounds), and shows "Waiting for a game lobby…" / "Reconnecting…" instead of old data if the hub
> restarts. It works for any lobby you host, not only Streamer Mode. URL options: `layout=corner|bar|frame`,
> `pos=tl|tr|bl|br`, `aspect=4:3|16:9`, `cam=0`, `chat=0`, `queue=0`, `toasts=0`, `code=1`, `mute=1`, `scale=0.5-3`, `room=CODE`.
> The URL contains a private key and only works on this computer: don't show it on stream (**New link** makes a new one).
> Keep the source's **Page permissions** at the lowest level. Security details: [SECURITY-LOCAL.md](SECURITY-LOCAL.md).
> The queue overlay below still works.

---

## Contents

1. [Quick setup](#quick-setup)
2. [Capturing the game](#capturing-the-game)
   - [Pop-out capture window](#pop-out-capture-window) (Firefox, Window Capture, other apps)
   - [Overlay on your RetroDuck screen (one monitor)](#overlay-on-your-retro-hub-screen-one-monitor)
   - [Getting the game's sound to viewers](#getting-the-games-sound-to-viewers) (OBS projector, Discord)
   - [Bezels and your hub theme](#bezels-and-your-hub-theme)
   - [Projector layout and the Up next list](#projector-layout-and-the-up-next-list) (second screen, Discord)
3. [The queue overlay](#the-queue-overlay)
4. [URL options](#url-options)
5. [Styling the overlay with custom CSS](#styling-the-overlay-with-custom-css)
6. [Building your own overlay (JSON API)](#building-your-own-overlay-json-api)
7. [Privacy on stream](#privacy-on-stream)
8. [Hotkeys](#hotkeys)
9. [Troubleshooting](#troubleshooting)

---

## Quick setup

1. In the RetroDuck window, press **▶ Start**. Use **Internet (Cloudflare Tunnel)** mode if viewers outside your Wi-Fi will play.
2. Host a **Co-op** game and turn on **Streamer Mode** in the lobby's **Match** card.
3. In the Match card, press **Copy** next to the OBS address. It looks like `http://localhost:8080/overlay/queue`.
4. In OBS: **Sources → + → Browser**, paste the address into **URL**, and set the size to about **460 × 400**.
5. Add a capture source for the game itself (see the next section).
6. Post your lobby's invite link in chat so viewers can join the line.

---

## Capturing the game

How you capture depends on where the game runs.

| Game runs in… | Capture with | Viewer picture effects visible? |
| --- | --- | --- |
| The browser (NES, SNES, N64, GBA, PS1…) | **Window Capture** of the browser window (or a dedicated browser window for the hub) | ✅ Yes |
| A native emulator (PS2, GameCube, Switch…) | **Window Capture** / **Game Capture** of the emulator window | ❌ No, they only show on the hub page |
| A native emulator, effects wanted | Capture the **hub's browser tab**, which shows the stream of the native game | ✅ Yes |

**Why picture effects disappear:** effects like Upside down, Mirror, Tiny screen, Invert colors and Black & white are applied to the hub page's view of the game. A capture taken straight from the emulator's own window never goes through that view. Control effects (invert, swap A/B, freeze) work either way, because they change inputs, not the picture.

**Tips**

- Give the hub its own browser window (not a tab among others) so Window Capture doesn't jump when you switch tabs.
- For game audio only, use OBS's **Application Audio Capture** on the browser or emulator instead of capturing all desktop audio. That keeps RetroDuck's voice chat out of the stream, or in it if you want it there.
- Turn on the hub's **Hide the code, invite link and passwords on my screen** before you go live (see [Privacy on stream](#privacy-on-stream)).

---

## Pop-out capture window

Use this when your app captures a **window** instead of adding a Browser Source: OBS or Streamlabs *Window Capture*, Discord, screen sharing in Firefox or Chrome, or a virtual camera. It's the same 📺 overlay (same layout and options) in its own clean window with no address bar, borders or scrollbars. Your OBS Browser Source URLs don't change.

**Open it:** ☰ → **📺 OBS overlay** → **🪟 Pop-out capture window** → pick the size and look → **🪟 Open pop-out**. Or press **📋 Copy** and open the link in another browser on this computer (for example Firefox). Like the overlay, it only works on the hub's own computer.

| Setting | URL | What it does |
| --- | --- | --- |
| Size | `w=1280&h=720` | Window size: 1280 × 720 (default), 1920 × 1080, 960 × 540, or vertical 1080 × 1920 / 540 × 960. The toolbar's size list resizes windows that the hub opened. |
| Background | `bg=transparent` / `green` / `magenta` / `black` | Transparent (default), chroma green `#00FF00`, chroma magenta `#FF00FF`, or solid black. A normal window can't be see-through, so with Transparent you see the browser's blank page colour: pick green or magenta and add a *Chroma Key* filter on the capture. |
| Mirror | `flipX=1` | Mirrors left and right (`scaleX(-1)`), for captures or virtual cameras that come out mirrored. |
| Flip | `flipY=1` | Turns it upside down (`scaleY(-1)`), for captures that come out flipped (seen with some Firefox and virtual camera setups). |
| Game sound | `audio=1` | Off by default, so the window never doubles your stream's sound. `mute=0` turns the pop-up tones back on. |

**In the window:** move the mouse and a small toolbar appears for 2.5 s. Hold it anywhere except a button and drag it out of the way; double-click the ⠿ grip to put it back at the top. The keys work without showing anything on screen: **B** next background, **1–4** pick one, **X** mirror, **Y** flip, **H** keep the toolbar shown (📌; it's in the capture while it shows). The cursor hides when it doesn't move. Every change goes into the window's address, so a reload keeps it. Changes made in the hub's dialog reach an open pop-out live, as long as both are in the same browser.

**How it stays live:** the window gets the hub's live feed (pushed, no polling), the same as the overlay. If you tick 🎬 *Show the game*, it gets its own game-feed connection; the hub serves up to 4 overlays and pop-outs at once. Browsers slow the timers of windows that are covered or not focused, so the pop-out's clock, fades and reconnects run on a Web Worker timer, which isn't slowed. The page uses only flat colours and 2D transforms: no `backdrop-filter`, 3D transforms or WebGL, which come out black in Windows Graphics Capture and BitBlt.

**Capture tips**
- In OBS *Window Capture*, pick the window titled **RetroDuck · Pop-out**, tick **Client Area**, and use *Windows 10 (1903 and up)* capture for Chromium browsers.
- If the picture freezes while a game covers the window, the browser has stopped drawing hidden windows. Chrome / Edge: start it with `--disable-backgrounding-occluded-windows`. Firefox: in `about:config` set `widget.windows.window_occlusion_tracking.enabled` to `false`. Or keep a sliver of the window uncovered.
- Don't show the window's address on stream: it holds the overlay key. If it leaks, press **🔑 New link** in the dialog.

## Overlay on your RetroDuck screen (one monitor)

If you stream by capturing your screen or the RetroDuck window, you can put the overlay right on the hub page: ☰ → **📺 OBS overlay** → **🪟 Pop-out capture window** → **📌 Show the overlay on my RetroDuck screen**.

- It's a floating window over the hub that shows the overlay's players, up next, clock and chat (not the game, which is already on your screen). It uses your OBS dialog options and your hub theme.
- Clicks go straight through it to the hub. Move the mouse over it to show its toolbar. Drag the toolbar to move the window, and drag the corner to resize it.
- **🙈 Codes hidden** blurs the lobby code, invite link, passwords and account IDs everywhere on the hub page, the same as *Hide the code, invite link and passwords on my screen* in the lobby. The PiP itself never shows the room code.
- **A− / A+** change the text size, and **✕** closes it. Where you put it and how big it is are remembered, and it comes back after a reload or a rematch. It also shows when the game is fullscreen.

## Getting the game's sound to viewers

Pictures and sound travel separately. A window capture, an OBS projector, or a Discord window share only picks up sound when it comes from an audio source that tool can hear. If your viewers see the game but hear nothing, find your setup below.

**First check:** the pop-out plays **no game sound by default** (so it never doubles your stream's sound). If the pop-out is where your sound should come from, tick **Game sound in the window** (`audio=1`) in ☰ → 📺 OBS overlay → 🪟 Pop-out capture window, then reopen the pop-out. A browser may start it muted until you click inside the window once.

| You stream with… | How the sound gets there |
| --- | --- |
| **OBS, Browser Source** (the overlay URL) | Tick **Control audio via OBS** on the source. The game's sound becomes its own mixer channel. Remove any Desktop Audio capture of the game, or you'll hear it twice. |
| **OBS, Window Capture** of the pop-out or the hub's browser window | Window Capture records pictures only. Add **Application Audio Capture** → pick the browser (`chrome.exe`, `msedge.exe` or `firefox.exe`). Or tick **Capture Audio** on the Window Capture source itself (OBS 30+). For the pop-out, also tick *Game sound in the window*. |
| **OBS projector** (right-click → Windowed / Fullscreen Projector) | A projector shows OBS's picture and **never plays sound**. Sharing it anywhere sends a silent picture. See the Discord row for how to add sound. |
| **Discord, sharing the OBS projector** | In OBS, open **Edit → Advanced Audio Properties** and set the game's audio source to **Monitor and Output**. Under **Settings → Audio → Advanced → Monitoring Device**, pick your normal speakers or headphones. OBS now plays the game's sound itself, so Discord can pick it up. In Discord, share the *Windowed Projector* window and leave **Sound** on in the Go Live box. |
| **Discord, sharing the pop-out window** | Tick *Game sound in the window* and share the **RetroDuck · Pop-out** window with **Sound** on. Discord picks up the sound of the app you share. If viewers still hear nothing (Discord sometimes misses browser sound), use the projector way above, or share your **whole screen** with Sound on. |
| **Discord, sharing the whole screen** | Discord sends all your computer's sound, including RetroDuck voice chat and notifications. Mute anything you don't want heard. |

**Tips**
- Only one place should play the game's sound. If both the hub tab and the pop-out play it, a capture of everything hears it twice. Mute the one you don't capture (right-click its browser tab → *Mute site*).
- Discord voice chat and RetroDuck voice chat can echo into each other. Use headphones.
- To check what viewers hear, record a 10-second OBS clip or ask a friend in the Discord call before you go live.

**Discord with sound, the easy way (Windows):** Discord's window share sends no sound from most apps. The free tool
[DiscordAudioStream](https://github.com/pol-rivero/DiscordAudioStream) (GPL-3.0) shares a window or an OBS projector together
with its audio: point it at the 🪟 pop-out (Projector layout, *Game sound in the window* on) and stream that in Discord.
It's a separate app, not part of RetroDuck; install it from its GitHub releases.

## Bezels and your hub theme

**🖼 Bezel** (`bezel=1`, on by default in the dialog): art from [The Bezel Project](https://github.com/thebezelproject) around the game, like a TV or console frame. Every game gets its own bezel when the pack has one, and otherwise the console's bezel. The game is fitted into the bezel's screen. It works in the Corner, Bottom bar and Game only layouts (Full frame and Vertical draw their own frame) and in the pop-out.
- RetroDuck ships no bezels. The first time a game shows, the hub downloads just that game's PNG from The Bezel Project on GitHub and keeps it in `cache/bezels/`. After that it works offline. Only PNG images are saved.
- Matching uses the game's name, so ROMs named the No-Intro way (`Super Mario World (USA)`) match best. Names without the region tag usually match too.
- Bezels are 16:9, so use a 16:9 Browser Source (1920 × 1080 or 1280 × 720).
- **On your own screen too:** when you host a browser game (NES, SNES, GBA, PS1…), the same bezel frames the game in your play screen, and the emulator sits inside the bezel's screen. **🖼 Bezel** in the game bar turns it off or on, and the hub remembers your choice. Only the host sees it; guests and the stream get the game picture as usual. With the bezel on, the emulator draws into a smaller box, so the picture sent to guests is a little smaller. Turn it off for the sharpest stream.

**🎨 My hub theme** (on by default; `theme=0` turns it off): the overlay uses the colors and heading font of the theme you picked in the hub (Settings → Theme), including your Custom theme. The hub page sends them to the overlay whenever you open the hub or change the theme on this computer. Off = the classic yellow look.

---

## Projector layout and the Up next list

**Projector** (☰ > 📺 OBS overlay > *Projector* layout, or the *📽 Projector* preset) turns the overlay into a whole
scene instead of a see-through layer: the game on the left, four seat cards on the right (P1 blue, P2 red, P3 green,
P4 yellow; an open seat is dashed and says *Open seat*), and a bar along the bottom that scrolls the lobby's
**📋 Up next** games. It has its own dark background, so it works as:

- an OBS Browser Source on its own (`/overlay?key=…&layout=projector`),
- the **pop-out capture window** (Open pop-out with the Projector layout) for a second monitor or a **Discord** screen
  share: share that window, with *Sound* on and *Game sound in the window* ticked in the pop-out options (see
  [Getting the game's sound to viewers](#getting-the-games-sound-to-viewers)). Only one window should play the game
  sound, or viewers hear it twice.

The seat cards show each player's name, *HOST* / *PLAYING* / *LAG* / *AWAY*, the mic icon and the seat-rotation clock.
The clock widget sits at the top right of the game, chat at the bottom left. Nothing in it takes clicks or controller
input: it only shows what the lobby is doing.

**📋 Up next** is the host's game queue, under *Game* in the lobby's Match card: **+ Add a game…** opens the same picker
as *Change…*, ▶ switches the lobby to that game (from the lobby, between matches), ↑ moves it up and ✕ removes it. A
game leaves the list when it becomes the lobby's game. Up to 20 games; guests see the list but can't change it. Only
the game names and consoles go to the overlay. ▶ remembers the pick only while the host's page stays open: after a
reload it asks you to pick that game again. Without any queued games, a Streamer Mode lobby's bar shows the viewers
waiting for a seat (*In line*) instead.

---

## The queue overlay

**Address:** `http://localhost:<port>/overlay/queue`. The default port is **8080**. If you changed it, the **Copy** button in the Match card always gives the right address.

**What it shows**

- **Now playing:** the game and console, then seats **P1–P4** with each player's name. Guest seats show **turn time left** (`m:ss`) when the turn timer is on. Seats played on the host's PC show as *"<host>'s PC"*.
- **Up next:** the first **5** people in the waiting line, plus *"+N more"* if the line is longer. If nobody is waiting, it says *"Nobody waiting. Join the stream's lobby!"* This part only appears in Streamer Mode lobbies.

**How it behaves**

- The background is transparent, and the overlay refreshes every **2 seconds**.
- With no lobby to show, it hides itself completely, so you can leave the source in your scene all the time.
- It shows names only: no IDs, codes or passwords.
- Without `?room=`, it picks the Streamer Mode lobby hosted **from this PC**. If there are several, it picks the most recently started one.

**Security:** the overlay answers **only to the hub's own computer**. Any request that comes in through the Cloudflare Tunnel or a proxy is refused (`403`), even if it arrives on localhost. That's why it needs no account or password. It isn't reachable online.

---

## URL options

Add these to the address. Separate the first with `?` and any more with `&`.

| Option | Example | What it does |
| --- | --- | --- |
| `room` | `?room=ABCD` | Show one specific lobby by its code instead of auto-picking. Works for any lobby on this hub, including ones that aren't in Streamer Mode (then only *Now playing* shows). |
| `side` | `?side=right` | Right-align the box, for the right edge of your scene. |
| `scale` | `?scale=1.5` | Zoom the overlay. Allowed range is about 0.3–4. Values outside it are ignored. |

Combined: `http://localhost:8080/overlay/queue?room=ABCD&side=right&scale=1.25`

> Using `scale` gives sharper text than stretching the source in OBS. If you scale up, make the Browser Source bigger to match.

---

## Styling the overlay with custom CSS

OBS Browser Sources have a **Custom CSS** box. These are the overlay's parts:

| Selector | What it is |
| --- | --- |
| `.box` | The whole panel (dark background, yellow left border) |
| `h1` | The *Now playing* / *Up next* headings |
| `.game` | The game · console line |
| `.slot` | `P1`…`P4` and `1.`…`5.` labels |
| `.name` | Player names |
| `.t` | Turn time left |
| `.next` | The *Up next* section |
| `body.right` | Present when `?side=right` is used |

**Examples**

```css
/* Purple accent instead of yellow */
.box { border-left-color: #a855f7; }
h1, .slot { color: #a855f7; }

/* Fully transparent panel, text with a shadow */
.box { background: none; box-shadow: none; }
body { text-shadow: 0 2px 4px #000; }

/* Different font (must be installed on this PC) */
body { font-family: "Press Start 2P", monospace; font-size: 14px; }

/* Hide Up next, show only who's playing */
.next { display: none; }

/* Hide the turn timer */
.t { display: none; }
```

Keep OBS's default `body { background-color: rgba(0,0,0,0); ... }` line in the Custom CSS box, or the background stops being transparent.

---

## Building your own overlay (JSON API)

The overlay reads `http://localhost:<port>/api/overlay` (with an optional `?room=CODE`). You can read the same data from your own Browser Source page, a StreamerBot / Touch Portal action, or a script. The same rule applies: **this PC only, not through a tunnel or proxy.**

**With a lobby:**

```json
{
  "on": true,
  "streamer": true,
  "game": "Super Mario Kart",
  "system": "SNES",
  "phase": "playing",
  "seats": [
    { "slot": 0, "name": "HostName's PC", "host": true,  "left": null },
    { "slot": 1, "name": "Viewer1",       "host": false, "left": 184000 }
  ],
  "next": ["Viewer2", "Viewer3"],
  "waiting": 2
}
```

**With no lobby:** `{ "on": false }`

| Field | Meaning |
| --- | --- |
| `on` | `false` means nothing to show (hide your overlay) |
| `streamer` | Whether Streamer Mode is on for this lobby |
| `game`, `system` | Game title and console name |
| `phase` | `lobby`, `loading`, `countdown` or `playing` |
| `seats[].slot` | Seat number, starting at 0 (P1 = 0) |
| `seats[].left` | Turn time left in **milliseconds**, or `null` with no timer (or the host's seats) |
| `next` | Up to 5 names next in line |
| `waiting` | Total people in line (can be more than `next`) |

Poll it every 1–2 seconds. It's cheap, but there's no reason to go faster than the overlay does.

---

## Privacy on stream

- **Hide the code, invite link and passwords on my screen** (in the lobby) blurs the lobby code, passwords, the overlay address and your account ID on *your* screen. The **Copy** buttons still work, so you can paste the invite into chat without showing it.
- It's saved per browser. Every player can turn it on for themselves.
- The owner password lives in the RetroDuck window under **Settings → Owner password**. Don't open that while the window is being captured.
- If you use **Display Capture** (the whole screen), anything you open is on stream. Window Capture of only the hub and emulator is safer.

---

## Hotkeys

| Key | Where | Does |
| --- | --- | --- |
| **Ctrl+Shift+R** | The hub's browser tab has focus | ↻ Rotate seats (host, Streamer Mode) |
| **↻** button | Match top bar / Match card | Same as above |

There is **no** global hotkey that works while a native emulator's window has focus. That would need a system-wide keyboard hook, which is how keyloggers work and what antivirus flags, so it's left out on purpose. Use the ↻ button, or bind an OBS hotkey or Stream Deck button to switch focus to the hub tab first.

---

## Troubleshooting

| Problem | Fix |
| --- | --- |
| Overlay is blank | Normal when there's no lobby to show. Open a Co-op lobby with Streamer Mode on, or add `?room=CODE`. Right-click the source → **Refresh** if you changed lobbies. |
| `Only on the hub's own computer.` / 403 | OBS has to run on the **same PC** as the hub and use `localhost`, not your Wi-Fi IP or the tunnel address. |
| Overlay doesn't load in Docker | Requests to a container usually arrive from Docker's network, not from `127.0.0.1`, so the hub refuses them. Run the hub natively on your streaming PC to use the overlay. |
| Wrong lobby shown | Add `?room=CODE` to pin it to one lobby. |
| Wrong port / "can't connect" | Copy the address from the Match card again. It always uses the hub's real port. Make sure the hub is started. |
| Black background instead of transparent | Keep OBS's default transparent `body` line in Custom CSS. |
| Text blurry | Use `?scale=` instead of stretching the source, and make the source bigger. |
| Picture effects not on stream | You're capturing the native emulator's window. Capture the hub's browser tab instead (see [Capturing the game](#capturing-the-game)). |
| Timer doesn't show | The turn timer is off (Match card), or that seat belongs to the host. |
