# RetroDuck: what is reachable, and how it's protected

RetroDuck runs a web server on your PC. Players reach it to play together, so it has to be reachable, but nothing
on it may let a stranger (or a website you happen to visit) read your files, your keys or your network details.
This page lists every part that answers **without an account login**, and the rules each one follows.

## Why "only from this computer" isn't enough on its own

A web page you visit can make your own browser send requests to `http://localhost` or to your LAN address. With a
trick called **DNS rebinding**, the page's own domain is pointed at `127.0.0.1`, so the browser treats the hub as
"the same site" and the request really does arrive from this computer. A check on the source address alone lets it
through. The fixes used here come from:

- NCC Group, [Preventing DNS Rebinding Attacks](https://github.com/nccgroup/singularity/wiki/Preventing-DNS-Rebinding-Attacks):
  accept only an allowlist of `Host` values (name **and** port); require authentication even on local services.
- Chrome, [Private Network Access](https://developer.chrome.com/blog/private-network-access-preflight): never answer
  its preflight with `Access-Control-Allow-Private-Network`, and don't send `Access-Control-Allow-Origin` for private resources.
- OBS, [obs-browser README](https://github.com/obsproject/obs-browser/blob/master/README.md) (Browser Source page
  permissions) and the [Remote Control Guide](https://obsproject.com/kb/remote-control-guide) (keep obs-websocket's password on).

All the checks live in one file, `core/net/localguard.mjs`, so every route uses the same rules.

## The parts without a login

| Part | Who may use it | Checks |
|---|---|---|
| **OBS overlay** `/overlay`, `/overlay/events`, `/overlay/cover` | OBS on the hub's PC | Loopback address **and** `Host` = `localhost`, `127.0.0.1` or `[::1]` with the hub's port; refused through tunnels/proxies; refused when another website asks (`Sec-Fetch-Site: cross-site`); the data needs the per-install key in the URL (`cache/overlay.key`, 128-bit, **New link** in the OBS dialog makes a new one). No CORS headers. Sends names, the game, the console and seat states only: never file paths, IP addresses or account IDs; the room code only if the streamer ticks it. |
| **🎬 Game feed** `/overlay/signal` (POST) + the `feed`/`signal` events | OBS on the hub's PC | Same checks and key as the overlay, plus the `X-Retro-Hub: overlay` header (a cross-site form or fetch can't send it without a preflight, which is never answered). Carries only WebRTC setup messages (an offer/answer under 32 KB or one ICE candidate) between the overlay and the **owner's lobby page hosted from this PC**; guests' messages are ignored. The video goes straight from that page to OBS on this computer: it never passes through the hub, and the overlay can't send anything back but its answer. |
| **🎛 Control dock** `/overlay/dock`, `/overlay/dock/act` (POST) | An OBS Custom Browser Dock on the hub's PC | Same address/`Host`/cross-site/proxy checks as the overlay, **its own key** (`cache/dock.key`; the overlay key can't act) and the `X-Retro-Hub: overlay` header. Actions only: timer, rotate seats (Streamer Mode), fire an effect, and only on the lobby hosted from this PC. **New link** renews both keys. |
| **Old queue overlay** `/overlay/queue`, `/api/overlay` | OBS on the hub's PC | The same address, `Host` and cross-site checks (no key, so old OBS links keep working). |
| **System Link** `/api/syslink/peer/*`, **GBA link cable** `/api/link/claim`, `/api/link/release` | Another hub's server on your LAN / virtual LAN | Private address only; refused through tunnels/proxies; refused when a browser sent it (`Origin`, `Sec-Fetch-Site`, `Sec-Fetch-Dest`, `Referer`); `Host` must be an IP address or a LAN-only name (`DESKTOP-AB12`, `*.local`, `*.lan`, `*.home.arpa`, `*.internal`), because DNS rebinding needs a public domain name. Rate-limited. |
| Sign-in page, icon, theme | Anyone who can reach the hub | Static files only. |

Everything else needs an account; owner-only actions also need the owner to be **on the hub's own computer**, the
request to come from the hub's own page (`Origin` check) and a custom `X-Retro-Hub` header. A website can't get your
login cookie (it is `HttpOnly`, `SameSite=Lax` and tied to the hub's address), so DNS rebinding can't reach these.

## 💬 Stream chat (Twitch, YouTube)

- Read-only and anonymous, the way Twitch documents for readers (`justinfan` nick on `irc-ws.chat.twitch.tv`): no login,
  no token, no password stored; RetroDuck can never post, moderate or see anything that isn't public.
- Every message is untrusted text: control and direction-override characters removed, names 25 / messages 300
  characters, colours only `#rrggbb`, shown with `textContent` (never HTML). The overlay never gets the login name.
- Chat commands can only fire the effects the streamer ticked, only in the lobby hosted from this PC while it runs,
  with the normal effect cooldowns plus 1 command per person per 1.5 s and 1 effect per person per 8 s. Chat never
  reaches inputs other than those effects, files, settings or the lobby chat. Settings: `cache/stream-chat.json`
  (owner on this PC only; `Origin` + `X-Retro-Hub` checked).
- **YouTube chat** (0.4.3): read-only with no login, no API key and no tracking cookies (only `SOCS=CAI`). Requests go
  only to `https://www.youtube.com`, built from a validated @handle, channel ID or video ID (never a URL someone typed);
  redirects are followed by hand and only within that host; values read from YouTube's page must match strict patterns;
  answers are capped (page 6 MB, chat 2 MB, 10 s); polling 1.5-5 s with back-off. Messages already in the chat when it
  connects can't fire commands. Same text cleaning and command limits as Twitch.
- **On stream** (0.4.3): moderation follows the platform: a deleted message (Twitch `CLEARMSG`, YouTube
  *deleted* actions), a timed-out / banned / removed chatter (`CLEARCHAT` with a name, YouTube *by author* actions) or a
  cleared chat removes those lines from the overlay and dock, by an opaque line number only. Links are shown as 🔗
  unless the streamer turns them on (commands still read the raw text). A blocked-words list (100 words, NFKC + any
  case, whole words) hides names and messages and stops their commands. Only the hub's own lines get the HUB badge.
- Lobby connections: a socket error (e.g. a message over the 64 KB limit) only closes that socket. Up to 0.4.0 it
  crashed the whole hub, so any signed-in user could stop it.

## Sensitive files

- **Wii U keys** (`otp.bin`, `seeprom.bin`) and `account.dat` in the guided setup: read in your browser, sent only to
  this hub on this computer, exact sizes checked, copied into the folder Cemu reads (what they replace is backed up
  first), never logged or sent back. The temporary copy is deleted before the hub answers. An existing Wii U profile
  with the same number is only replaced after you tick that you want it.
- **🌐 Online panel**: your home folder is shown as `%USERPROFILE%` (or `~`), so streaming or sharing the panel doesn't
  show your Windows user name.
- **Patcher downloads**: patch files only (never ROMs), `https` on GitHub hosts only, and the SHA-256 must match the catalog.

## For streamers

- In OBS, keep the Browser Source's **Page permissions** at the lowest level: the overlay never calls OBS.
- If you use OBS's WebSocket server, keep **Enable Authentication** on with a password. Without it, any web page
  can talk to OBS (and read your stream key).
- Don't show the overlay URL on stream. If it leaks, press **New link** in the hub's OBS dialog.

## Remote-code-execution review (0.4.0)

Every place where RetroDuck runs a program, writes a file, or turns someone's input into keys or buttons on your PC
was traced back to who can reach it. What was found and changed:

| Area | Finding | Change |
|---|---|---|
| **Keyboard mode** (guests' buttons become keys on your PC when no virtual gamepad driver is installed) | Keys only go to a focused window from `emulators/`, from a fixed key table. But an emulator's own **file dialog** counted too, and guests' keys include letters, digits, `\ / .` and Numpad Enter, so a guest could type a path into it and confirm it. | Keys go only to the emulator's **main** window: never a dialog (`#32770`) or any window that has an owner window. The check is per window, not per program. |
| **EmulatorJS cores** (downloaded from cdn.emulatorjs.org, run inside the hub page with your session) | Pinned by version folder only: a changed file on the CDN would have been served. | Every core file has a pinned size + SHA-256 (`core/ejs-cores.json`, 200 files, cross-checked with cores cached on earlier days). Unknown names are refused, a mismatching download is deleted, a cached file is checked before it's served. |
| **WebSocket** `/ws` | Only the login cookie was checked. The cookie is `SameSite=Lax`, but "same site" ignores the port, so another web page on `localhost` could have used your session in lobbies (not run programs). | The `Origin` must be this hub (or the public name a tunnel forwarded). |
| **Link cable host** (VBA-M link, from another hub) | The host name could start with `-`, and it lands on the emulator's command line. | It must start with a letter or digit. |
| **Updater** | Files it must never overwrite (`.env`, `library-folders.json`...) were matched case-sensitively; Windows doesn't care about case. | Matched case-insensitively, trailing dots/spaces ignored. |
| **Lobby messages** | Names like `constructor` / `__proto__` passed some lookups (no crash path was found, checked against the old server). | Those lookup tables have no prototype; a message that throws is logged and dropped instead of reaching Node. |

Checked and fine as they were: programs are started with argument lists (never a shell) and only for library
games whose file type a console takes (no console takes `.exe`, `.bat`, `.lnk`, scripts); no web route can add
an emulator or a PC game (only `python apps.py` on your PC); every request path goes through a join that stays
inside its folder; uploads keep a cleaned base name; the updater accepts only GitHub, checks GitHub's SHA-256,
scans with Defender, refuses `..`, `:`, `\` and absolute paths in the zip, and installs packages with
`--ignore-scripts`; Flash games run with Ruffle's script access, networking and URL opening off; Android package
names must look like `com.example.game` before they reach `adb shell`; the PowerShell calls pass paths as
environment variables or a strictly checked IP; every response has `nosniff` and a script policy without inline scripts.
