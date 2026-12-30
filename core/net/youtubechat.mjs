// 💬 YouTube live chat, READ-ONLY, for the OBS overlay and chat commands. YouTube has no anonymous chat socket like
// Twitch's, so this reads the chat the way youtube.com's own chat box does: load the stream's watch page once, then
// ask for new messages every few seconds. The approach follows the MIT-licensed youtube-chat library
// (github.com/LinaTsukusu/youtube-chat, (c) 2021 LinaTsukusu); this is a smaller rewrite with the safety rules below.
//
// Safety:
//  - No account, no login, no OAuth, no API key from the streamer: RetroDuck can never post, moderate or see anything
//    private. It reads the same public chat anyone can open in a browser. Only cookie sent: SOCS=CAI ("reject all" on
//    YouTube's consent screen), so no tracking cookies; cookies YouTube sets are ignored.
//  - Requests go ONLY to https://www.youtube.com: the address is built from a validated @handle, channel id or video id
//    (never a URL typed by someone), redirects are followed by hand and only within www.youtube.com, and the values
//    taken from YouTube's page (key, client version, continuation) must match strict patterns before they're used.
//  - Every response is size-capped (page 6 MB, chat 2 MB) and time-limited (10 s); polling is never faster than every
//    1.5 s, and failures back off (2 s up to 60 s). Not live: checks again once a minute.
//  - Everything in a message is untrusted text: control and direction characters removed, lengths capped, shown with
//    textContent only. Messages that were already in the chat when it connected are marked backlog, so they can't
//    fire chat commands.
//  - It's an unofficial reader of YouTube's web chat: if YouTube changes its page, it shows an error until updated.

const HOST = "www.youtube.com";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
const PAGE_MAX = 6 * 1024 * 1024, CHAT_MAX = 2 * 1024 * 1024, TIMEOUT = 10000;
const clean = (s, n) => String(s ?? "").replace(/[\x00-\x1f\x7f​-‏‪-‮⁦-⁩]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);

/** "@handle", "UC…" (channel id) or "v:<video id>" from what the streamer typed, or "" if it isn't one of those. */
export function cleanYouTube(s) {
  let t = String(s || "").trim().slice(0, 200);
  if (!t) return "";
  let u = null;
  if (/^(https?:\/\/)?((www|m)\.)?(youtube\.com|youtu\.be)\//i.test(t)) { try { u = new URL(/^https?:/i.test(t) ? t : "https://" + t); } catch { return ""; } }
  if (u) {
    const host = u.hostname.toLowerCase(), parts = u.pathname.split("/").filter(Boolean);
    if (host === "youtu.be") t = "v:" + (parts[0] || "");
    else if (parts[0] === "watch") t = "v:" + (u.searchParams.get("v") || "");
    else if (parts[0] === "live" || parts[0] === "shorts") t = "v:" + (parts[1] || "");
    else if (parts[0] === "channel") t = parts[1] || "";
    else if (parts[0]?.startsWith("@")) t = parts[0];
    else return "";
    try { t = decodeURIComponent(t); } catch { return ""; }
  }
  if (/^v:[A-Za-z0-9_-]{11}$/.test(t)) return t;
  if (/^UC[A-Za-z0-9_-]{22}$/.test(t)) return t;
  if (!t.startsWith("@") && /^[A-Za-z0-9._-]{3,30}$/.test(t) && !/^UC[A-Za-z0-9_-]{22}$/.test(t)) t = "@" + t;
  return /^@[A-Za-z0-9._-]{3,30}$/.test(t) ? t : "";
}
/** The page to start from. Only ever www.youtube.com, from a value cleanYouTube() accepted. */
export function pageUrl(target) {
  if (target.startsWith("v:")) return `https://${HOST}/watch?v=${encodeURIComponent(target.slice(2))}`;
  if (target.startsWith("UC")) return `https://${HOST}/channel/${encodeURIComponent(target)}/live`;
  return `https://${HOST}/${encodeURIComponent(target)}/live`.replace("%40", "@");
}

class YtError extends Error { constructor(msg, kind = "error") { super(msg); this.kind = kind; } }

async function readCapped(res, max) {
  const len = Number(res.headers.get("content-length") || 0);
  if (len > max) throw new YtError("YouTube sent more than expected.");
  const reader = res.body.getReader(), chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) { try { await reader.cancel(); } catch {} throw new YtError("YouTube sent more than expected."); }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}
// fetch with redirects followed by hand, only inside https://www.youtube.com.
async function ytFetch(url, init, max, signal) {
  for (let hop = 0; hop < 4; hop++) {
    const u = new URL(url);
    if (u.protocol !== "https:" || u.hostname !== HOST) throw new YtError(u.hostname.endsWith("consent.youtube.com") || u.hostname === "consent.google.com"
      ? "YouTube asked for cookie consent; try the stream's video link instead." : "YouTube sent the request somewhere else.");
    const res = await fetch(u, { ...init, redirect: "manual", signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT)]),
      headers: { "User-Agent": UA, "Accept-Language": "en-US,en;q=0.9", Cookie: "SOCS=CAI", ...(init.headers || {}) } });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location"); try { await res.body?.cancel(); } catch {}
      if (!loc) throw new YtError("YouTube answered with an empty redirect.");
      url = new URL(loc, u).href; init = { ...init, method: "GET", body: undefined }; continue;
    }
    if (res.status === 404) { try { await res.body?.cancel(); } catch {} throw new YtError("YouTube doesn't know that channel or video.", "notfound"); }
    if (res.status === 429) { try { await res.body?.cancel(); } catch {} throw new YtError("YouTube says too many requests; waiting a bit."); }
    if (!res.ok) { try { await res.body?.cancel(); } catch {} throw new YtError(`YouTube answered ${res.status}.`); }
    return readCapped(res, max);
  }
  throw new YtError("Too many redirects from YouTube.");
}

/** From a watch / live page: what the chat requests need. Throws YtError kind "notlive" when nothing is live. */
export function parsePage(html) {
  const id = /<link rel="canonical" href="https:\/\/www\.youtube\.com\/watch\?v=([A-Za-z0-9_-]{11})">/.exec(html)?.[1];
  if (!id) throw new YtError("Not live right now.", "notlive");
  if (/['"]isReplay['"]:\s*true/.test(html)) throw new YtError("That stream has ended.", "notlive");
  const key = /['"]INNERTUBE_API_KEY['"]:\s*['"]([A-Za-z0-9_-]{20,80})['"]/.exec(html)?.[1];
  const ver = /['"]INNERTUBE_CLIENT_VERSION['"]:\s*['"]([\d.]{3,30})['"]/.exec(html)?.[1] || /['"]clientVersion['"]:\s*['"]([\d.]{3,30})['"]/.exec(html)?.[1];
  // The live chat's own continuation (liveChatRenderer), else the page's first one (as youtube-chat does).
  const cont = /"liveChatRenderer":\{"continuations":\[\{"\w+ContinuationData":\{(?:"timeoutMs":\d+,)?"continuation":"([A-Za-z0-9%_=-]{10,3000})"/.exec(html)?.[1]
    || /['"]continuation['"]:\s*['"]([A-Za-z0-9%_=-]{10,3000})['"]/.exec(html)?.[1];
  if (!key || !ver) throw new YtError("Couldn't read YouTube's page (it may have changed).");
  if (!cont) throw new YtError("That stream has no live chat (or chat is off).", "notlive");
  return { id, key, ver, cont };
}

const runsText = runs => (Array.isArray(runs) ? runs : []).slice(0, 200).map(r => typeof r?.text === "string" ? r.text
  : r?.emoji ? (r.emoji.isCustomEmoji ? (r.emoji.shortcuts?.[0] || "") : (r.emoji.emojiId || r.emoji.shortcuts?.[0] || "")) : "").join("");

/** One chat item as RetroDuck uses it (same fields as twitchchat.mjs toMessage, plus src/paid/id), or null. */
export function toMessage(action) {
  const item = action?.addChatItemAction?.item;
  if (!item || typeof item !== "object") return null;
  const r = item.liveChatTextMessageRenderer || item.liveChatPaidMessageRenderer || item.liveChatPaidStickerRenderer || item.liveChatMembershipItemRenderer;
  if (!r) return null;
  const chan = /^UC[A-Za-z0-9_-]{22}$/.test(r.authorExternalChannelId || "") ? r.authorExternalChannelId : "";
  const name = clean(String(r.authorName?.simpleText || "").replace(/^@/, ""), 30);
  if (!chan || !name) return null;
  let mod = false, owner = false, member = false;
  for (const b of Array.isArray(r.authorBadges) ? r.authorBadges.slice(0, 10) : []) {
    const br = b?.liveChatAuthorBadgeRenderer; if (!br) continue;
    if (br.customThumbnail) member = true;
    const t = br.icon?.iconType;
    if (t === "OWNER") owner = true; else if (t === "MODERATOR") mod = true;
  }
  const paid = clean(r.purchaseAmountText?.simpleText || "", 20);
  let text = runsText(r.message?.runs);
  if (item.liveChatMembershipItemRenderer) text = runsText(r.headerSubtext?.runs) || "New member";
  else if (item.liveChatPaidStickerRenderer && !text) text = clean(r.sticker?.accessibility?.accessibilityData?.label || "Super Sticker", 80);
  return {
    id: clean(item[Object.keys(item)[0]]?.id || "", 120), src: "yt",
    user: "yt:" + chan, name, text: clean(text, 300), color: "",
    mod: mod || owner, broadcaster: owner, sub: member, vip: false, bits: 0, paid,
    reward: "", highlighted: !!paid || !!item.liveChatMembershipItemRenderer, me: false,
  };
}

/** A chat response: messages, the next continuation and how long to wait. ended: the chat is gone (stream over). */
export function parseChat(json) {
  const c = json?.continuationContents?.liveChatContinuation;
  if (!c) return { ended: true, messages: [], next: "", delay: 0 };
  const cd = c.continuations?.[0] || {};
  const d = cd.invalidationContinuationData || cd.timedContinuationData || cd.reloadContinuationData || {};
  const next = /^[A-Za-z0-9%_=-]{10,3000}$/.test(d.continuation || "") ? d.continuation : "";
  const acts = Array.isArray(c.actions) ? c.actions.slice(0, 300) : [];
  const messages = acts.map(toMessage).filter(Boolean);
  // Moderation: deleted messages and everything by a removed / banned author come off the overlay too.
  const removals = [];
  for (const a of acts) {
    const id = a?.markChatItemAsDeletedAction?.targetItemId || a?.removeChatItemAction?.targetItemId;
    if (typeof id === "string" && id) { removals.push({ id: clean(id, 120) }); continue; }
    const ch = a?.markChatItemsByAuthorAsDeletedAction?.externalChannelId || a?.removeChatItemByAuthorAction?.externalChannelId;
    if (/^UC[A-Za-z0-9_-]{22}$/.test(ch || "")) removals.push({ user: "yt:" + ch });
  }
  // YouTube's own chat box waits timeoutMs; keep it between 1.5 s and 5 s so commands still feel live.
  const delay = Math.max(1500, Math.min(5000, Number(d.timeoutMs) || 2000));
  return { ended: !next, messages, removals, next, delay };
}

export class YouTubeChat {
  constructor({ target, onMessage, onState, onRemove }) {
    this.target = cleanYouTube(target);
    this.onMessage = onMessage || (() => {}); this.onState = onState || (() => {}); this.onRemove = onRemove || (() => {});
    this.closed = false; this.state = "off"; this.why = ""; this.abort = new AbortController(); this.sleepT = null; this.wake = null;
    this.seen = new Set();
    if (this.target) this._run();
  }
  _set(state, why = "") { if (state === this.state && why === this.why) return; this.state = state; this.why = why; try { this.onState(state, why); } catch {} }
  _sleep(ms) { return new Promise(res => { this.wake = res; this.sleepT = setTimeout(res, ms); }); }
  async _run() {
    let opt = null, wait = 2000, first = true;
    while (!this.closed) {
      try {
        if (!opt) {
          this._set(this.state === "live" ? "connecting" : this.state === "waiting" ? "waiting" : "connecting", this.state === "waiting" ? this.why : "");
          opt = parsePage(await ytFetch(pageUrl(this.target), { method: "GET" }, PAGE_MAX, this.abort.signal));
          first = true;
        }
        const body = JSON.stringify({ context: { client: { clientName: "WEB", clientVersion: opt.ver, hl: "en", gl: "US" } }, continuation: opt.cont });
        const raw = await ytFetch(`https://${HOST}/youtubei/v1/live_chat/get_live_chat?key=${encodeURIComponent(opt.key)}&prettyPrint=false`,
          { method: "POST", body, headers: { "Content-Type": "application/json" } }, CHAT_MAX, this.abort.signal);
        let json; try { json = JSON.parse(raw); } catch { throw new YtError("YouTube's chat answer wasn't readable."); }
        const r = parseChat(json);
        if (r.ended) { opt = null; throw new YtError("The stream's chat has ended.", "notlive"); }
        this._set("live"); wait = 2000;
        for (const m of r.messages) {
          if (m.id) { if (this.seen.has(m.id)) continue; this.seen.add(m.id); if (this.seen.size > 1000) this.seen.delete(this.seen.values().next().value); }
          try { this.onMessage({ ...m, backlog: first }); } catch {}
        }
        for (const x of r.removals) try { this.onRemove(x); } catch {}
        first = false; opt.cont = r.next;
        await this._sleep(r.delay);
      } catch (e) {
        if (this.closed) break;
        opt = null;
        if (e?.kind === "notlive" || e?.kind === "notfound") {
          this._set(e.kind === "notfound" ? "error" : "waiting", `${e.message} Checking again every minute.`);
          await this._sleep(60000);
        } else {
          this._set("retrying", e instanceof YtError ? e.message : e?.name === "TimeoutError" ? "YouTube didn't answer in time." : "Couldn't reach YouTube.");
          await this._sleep(wait); wait = Math.min(wait * 2, 60000);
        }
      }
    }
  }
  close() { this.closed = true; try { this.abort.abort(); } catch {} clearTimeout(this.sleepT); this.wake?.(); this._set("off"); }
}
