// 🎥 Streamer tools behind the OBS overlay: live chat (Twitch and YouTube, read-only), chat points + !commands that fire viewer
// effects, channel-point rewards bound to effects, and a speedrun timer. Owner settings live in cache/stream-chat.json.
// Safety rules (see docs/SECURITY-LOCAL.md): chat text is untrusted plain text (cleaned in twitchchat.mjs, shown with
// textContent only); every chat action is rate-limited per user and overall; chat can only pick from the effects the
// streamer ticked, and only in the lobby hosted from this PC while a match runs. Chat never reaches the lobby's
// inputs, files or settings.
import fs from "node:fs";
import path from "node:path";
import { TwitchChat, cleanChannel } from "../net/twitchchat.mjs";
import { YouTubeChat, cleanYouTube } from "../net/youtubechat.mjs";

const HISTORY = 30, MAX_USERS = 5000, POINT_CAP = 30, ACTIVE_MS = 10 * 60e3;
// Short names chat can type. !fx <name> works too.
export const ALIASES = { invert: "invert", swap: "swapab", swapab: "swapab", freeze: "freeze", fast: "fast", speed: "fast", slow: "slow",
  pause: "pause", rewind: "rewind", flip: "flip", upsidedown: "flip", mirror: "mirror", gray: "gray", grey: "gray", bw: "gray",
  negative: "negative", tiny: "tiny" };
Object.setPrototypeOf(ALIASES, null);
const DEFAULTS = { channel: "", youtube: "", links: false, blocked: [], show: true, commands: true, effects: ["flip", "mirror", "gray", "negative", "tiny", "invert", "swapab"],
  modsFree: true, startPoints: 3, earnMin: 1, bitsPerPoint: 10, rewards: {} };

// Links in chat lines become 🔗 unless the streamer turns links on (scam links on stream). Commands still read the raw text.
const LINK = /\b(?:https?:\/\/|www\.)\S+|\b[a-z0-9][a-z0-9-]{0,62}(?:\.[a-z0-9-]{1,63})*\.(?:com|net|org|gg|tv|io|ly|me|co|xyz|ru|info|link|app|dev|shop|live|biz|us|uk|de|fr|be|to|cc|site|online|click|top|gift|store|club|fun|pro|cn|tk|ml|ga|cf|gq|zip|mov)\b(?:\/\S*)?/gi;
export const hideLinks = s => String(s).replace(LINK, "🔗");
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// Blocked words: whole words (or phrases), any case, also in fancy Unicode letters (NFKC). Matches the name or the text.
export function blockedRe(words) {
  const list = (Array.isArray(words) ? words : []).map(w => String(w).normalize("NFKC").toLowerCase().trim()).filter(Boolean);
  return list.length ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${list.map(esc).join("|")})(?![\\p{L}\\p{N}])`, "iu") : null;
}

export function createStreamTools({ cacheDir, fxCodes, onChat, onToast, onChange, trigger, onRemove = () => {} }) {
  const file = path.join(cacheDir, "stream-chat.json");
  let cfg = { ...DEFAULTS };
  try { cfg = clean({ ...DEFAULTS, ...JSON.parse(fs.readFileSync(file, "utf8")) }); } catch {}
  let client = null, chatState = { state: "off", why: "" }, learn = null;
  let yt = null, ytState = { state: "off", why: "" };   // learn: { code, until } (bind the next redemption)
  const history = [], users = new Map();
  // The last lines shown, so a deleted message / banned user can be taken off the overlay. The overlay only ever
  // gets the line's number (k), never the chatter's login or channel id.
  const recent = []; let nextK = 1, blockRe = null;
  let lastToast = 0, lastHelp = 0;

  function clean(c) {
    const fx = new Set(fxCodes);
    const rewards = {};
    for (const [id, code] of Object.entries(c.rewards || {}).slice(0, 50)) if (/^[0-9a-f-]{8,64}$/i.test(id) && fx.has(code)) rewards[id.toLowerCase()] = code;
    const n = (v, lo, hi, d) => { v = Number(v); return Number.isFinite(v) ? Math.max(lo, Math.min(hi, Math.round(v))) : d; };
    const blocked = [...new Set((Array.isArray(c.blocked) ? c.blocked : []).slice(0, 200)
      .map(w => String(w ?? "").replace(/[\x00-\x1f\x7f]/g, " ").replace(/\s+/g, " ").trim().toLowerCase().slice(0, 30)).filter(w => w.length >= 2))].slice(0, 100);
    return { channel: cleanChannel(c.channel), youtube: cleanYouTube(c.youtube), links: c.links === true, blocked, show: c.show !== false, commands: c.commands !== false,
      effects: [...new Set((Array.isArray(c.effects) ? c.effects : []).filter(x => fx.has(x)))], modsFree: c.modsFree !== false,
      startPoints: n(c.startPoints, 0, POINT_CAP, 3), earnMin: n(c.earnMin, 1, 30, 1), bitsPerPoint: n(c.bitsPerPoint, 1, 1000, 10), rewards };
  }
  const save = () => { try { fs.writeFileSync(file, JSON.stringify(cfg, null, 1)); } catch {} };

  blockRe = blockedRe(cfg.blocked);
  function connect() {
    client?.close(); client = null;
    if (!cfg.channel) { chatState = { state: "off", why: "" }; onChange(); return; }
    client = new TwitchChat({ channel: cfg.channel, onMessage, onRemove: removeLines, onState: (state, why) => { chatState = { state, why }; onChange(); } });
  }
  // YouTube: read-only, no login (core/net/youtubechat.mjs). Same commands and points as Twitch chat.
  function connectYT() {
    yt?.close(); yt = null;
    if (!cfg.youtube) { ytState = { state: "off", why: "" }; onChange(); return; }
    yt = new YouTubeChat({ target: cfg.youtube, onMessage, onRemove: removeLines, onState: (state, why) => { ytState = { state, why }; onChange(); } });
  }

  function userOf(m) {
    let u = users.get(m.user);
    if (!u) {
      if (users.size >= MAX_USERS) users.delete(users.keys().next().value);
      u = { pts: cfg.startPoints, last: 0, earn: Date.now(), fxAt: 0, cmdAt: 0, name: m.name };
      users.set(m.user, u);
    }
    u.name = m.name;
    return u;
  }
  // +1 point every earnMin minutes for everyone who chatted in the last 10 minutes (lurkers can't be seen anonymously).
  setInterval(() => {
    const now = Date.now(), step = cfg.earnMin * 60e3;
    for (const u of users.values()) if (now - u.last < ACTIVE_MS && now - u.earn >= step) { u.earn = now; if (u.pts < POINT_CAP) u.pts++; }
  }, 5000).unref();

  const chatLineOf = m => ({ k: nextK++, name: cfg.links ? m.name : hideLinks(m.name), color: m.color, text: cfg.links ? m.text : hideLinks(m.text), mod: m.mod, sub: m.sub, vip: m.vip, bits: m.bits, me: m.me,
    hl: m.highlighted || !!m.reward, ...(m.src === "yt" ? { src: "yt" } : {}), ...(m.paid ? { paid: m.paid } : {}) });

  function toast(kind, text, force) {
    const now = Date.now();
    if (!force && now - lastToast < 4000) return;      // chat can't flood the overlay with pop-ups
    lastToast = now; onToast({ kind, name: "", text });
  }

  // A deleted message ({id}), everything from one chatter ({user}: timeout, ban, "remove all") or the whole chat ({all}).
  function removeLines(ev) {
    let ks;
    if (ev?.all) { ks = recent.map(r => r.k); recent.length = 0; }
    else {
      const hit = r => (ev?.id && r.id === ev.id) || (ev?.user && r.user === ev.user);
      ks = recent.filter(hit).map(r => r.k);
      for (let i = recent.length - 1; i >= 0; i--) if (hit(recent[i])) recent.splice(i, 1);
    }
    if (!ks.length && !ev?.all) return;
    const gone = new Set(ks);
    for (let i = history.length - 1; i >= 0; i--) if (ev?.all || gone.has(history[i].k)) history.splice(i, 1);
    onRemove(ev?.all ? { all: true } : { ks });
  }
  function show(m) {
    const line = chatLineOf(m);
    history.push(line); if (history.length > HISTORY) history.shift();
    recent.push({ k: line.k, id: m.id || "", user: m.user }); if (recent.length > 300) recent.shift();
    onChat(line);
  }

  function onMessage(m) {
    const now = Date.now();
    // Blocked words (name or text): not shown and can't run commands.
    if (blockRe && blockRe.test(`${m.name}\n${m.text}`.normalize("NFKC"))) return;
    // YouTube hands over the last few messages when it connects: show them, but they can't earn or spend anything.
    if (m.backlog) { if (cfg.show) show(m); return; }
    const u = userOf(m);
    u.last = now;
    if (m.bits) u.pts = Math.min(POINT_CAP * 4, u.pts + Math.floor(m.bits / cfg.bitsPerPoint));
    if (m.paid) u.pts = Math.min(POINT_CAP * 4, u.pts + 5);        // a YouTube Super Chat / Super Sticker
    // Channel-point reward: bind it (learn mode) or fire its effect for free (they spent channel points on it).
    if (m.reward) {
      if (learn && learn.until > now) {
        const code = learn.code;
        cfg.rewards[m.reward] = code; learn = null; save(); onChange();
        toast("ach", `Channel-point reward linked to !${Object.keys(ALIASES).find(a => ALIASES[a] === code) || code}`, true);
        return;
      } else if (cfg.rewards[m.reward]) {
        const why = trigger(cfg.rewards[m.reward], `${m.name} (reward)`, { free: true });
        toast(why ? "leave" : "fx", why ? `${m.name}'s reward didn't run: ${why}` : `🎁 ${m.name} redeemed it!`, !!why);
      }
    }
    if (cfg.show) {
      show(m);
    }
    if (!cfg.commands || !m.text.startsWith("!")) return;
    const [cmd0, arg] = m.text.slice(1).toLowerCase().split(/\s+/);
    if (now - u.cmdAt < 1500) return;                  // one command per user per 1.5 s
    u.cmdAt = now;
    if (cmd0 === "points" || cmd0 === "pts") return toast("save", `${m.name}: ${u.pts} point${u.pts === 1 ? "" : "s"}`);
    if (cmd0 === "fx" && !arg || cmd0 === "effects") {
      if (now - lastHelp < 30000) return;
      lastHelp = now;
      const list = cfg.effects.map(c => "!" + (Object.keys(ALIASES).find(a => ALIASES[a] === c) || c)).join(" ");
      return toast("save", list ? `Chat effects: ${list} · !points` : "Chat effects are off", true);
    }
    const code = ALIASES[cmd0 === "fx" ? arg : cmd0];
    if (!code || !cfg.effects.includes(code)) return;
    const free = cfg.modsFree && m.mod;
    if (!free && now - u.fxAt < 8000) return;
    const why = trigger(code, m.name, { free, pay: free ? null : cost => { if (u.pts < cost) return `${m.name} needs ${cost} points (has ${u.pts})`; u.pts -= cost; return ""; } });
    if (!why) u.fxAt = now;
    else toast("leave", why);
  }

  // ---- speedrun timer (owner controls it from the hub's OBS dialog; the overlay counts up on its own)
  const timer = { state: "idle", startAt: 0, acc: 0, splits: [] };
  const elapsed = () => timer.acc + (timer.state === "run" ? Date.now() - timer.startAt : 0);
  function timerAct(act) {
    const now = Date.now();
    if (act === "start") { if (timer.state === "run") return; if (timer.state === "idle") { timer.acc = 0; timer.splits = []; } timer.state = "run"; timer.startAt = now; }
    else if (act === "pause") { if (timer.state !== "run") return; timer.acc = elapsed(); timer.state = "pause"; }
    else if (act === "split") { if (timer.state !== "run" || timer.splits.length >= 60) return; const t = elapsed(); if (t - (timer.splits.at(-1) || 0) < 300) return; timer.splits.push(t); }
    else if (act === "undo") timer.splits.pop();
    else if (act === "finish") { if (timer.state === "idle") return; timer.acc = elapsed(); timer.splits.push(timer.acc); timer.state = "done"; }
    else if (act === "reset") { timer.state = "idle"; timer.acc = 0; timer.splits = []; }
    else return;
    onChange();
  }
  const timerState = () => timer.state === "idle" ? null : { state: timer.state, startAt: timer.state === "run" ? timer.startAt - timer.acc : 0, ms: elapsed(), splits: timer.splits.slice(-8), n: timer.splits.length };

  connect(); connectYT();
  return {
    history: () => history.slice(-15),
    timerAct, timerState,
    showChat: () => cfg.show && (!!cfg.channel || !!cfg.youtube),
    // 🛡 the same blocked words also keep player names off the stream (seats, the line, Up next, pop-ups)
    nameBlocked: s => !!blockRe && blockRe.test(String(s ?? "").normalize("NFKC")),
    settings: () => ({ ...cfg, rewards: Object.entries(cfg.rewards).map(([id, code]) => ({ id: id.slice(0, 8) + "…", key: id, code })),
      status: chatState.state, why: chatState.why, ytStatus: ytState.state, ytWhy: ytState.why, learning: learn && learn.until > Date.now() ? learn.code : null, chatters: users.size, aliases: ALIASES }),
    update(body) {
      const before = cfg.channel, beforeYT = cfg.youtube;
      if (body.test) {               // "Send a test message": shows in the overlay's chat box, no Twitch needed
        // sys: the hub's own line, drawn with a HUB badge that no chat message can get.
        const line = { k: nextK++, sys: true, name: "RetroDuck", color: "#ffd60a", text: "Test message: your chat box works ✓", mod: false, sub: false, vip: false, bits: 0, me: false, hl: true };
        history.push(line); if (history.length > HISTORY) history.shift(); onChat(line); return;
      }
      if (body.removeReward) { delete cfg.rewards[String(body.removeReward).toLowerCase()]; }
      else if (body.learn !== undefined) { learn = fxCodes.includes(body.learn) ? { code: body.learn, until: Date.now() + 120e3 } : null; }
      else { cfg = clean({ ...cfg, ...body, rewards: cfg.rewards }); blockRe = blockedRe(cfg.blocked); }
      save();
      if (cfg.channel !== before || cfg.youtube !== beforeYT) {
        history.length = 0; users.clear();
        if (cfg.channel !== before) connect();
        if (cfg.youtube !== beforeYT) connectYT();
        onChange();
      } else onChange();
    },
    close() { client?.close(); yt?.close(); },
    inject: onMessage,                 // tests only (feeds a parsed chat message in); not reachable from HTTP
    injectRemove: removeLines,         // tests only
    points: user => users.get(user)?.pts ?? null,
  };
}
