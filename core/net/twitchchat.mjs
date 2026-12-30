// 💬 Twitch chat, READ-ONLY, for the OBS overlay and chat commands. Connects the way Twitch documents for anonymous
// readers (https://dev.twitch.tv/docs/chat/irc/): WebSocket to irc-ws.chat.twitch.tv, nick "justinfan<number>", no
// password, no token, no account. So RetroDuck can never post, moderate or see anything private: it reads the same
// public chat anyone can open in a browser. Everything in a message is untrusted text: control characters are
// removed, lengths are capped, colours must be #rrggbb, and the overlay shows it with textContent only.
import WebSocket from "ws";

const URL_IRC = "wss://irc-ws.chat.twitch.tv:443";
export const cleanChannel = s => { const c = String(s || "").trim().toLowerCase().replace(/^#/, "").replace(/^https?:\/\/(www\.)?twitch\.tv\//, "").replace(/[/?#].*$/, ""); return /^[a-z0-9_]{3,25}$/.test(c) ? c : ""; };
const clean = (s, n) => String(s ?? "").replace(/[\x00-\x1f\x7f​-‏‪-‮⁦-⁩]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);

// IRCv3 tag values escape ; space \ CR LF as \: \s \\ \r \n.
const unescapeTag = v => v.replace(/\\(.)/g, (_, c) => ({ ":": ";", s: " ", "\\": "\\", r: "", n: "" })[c] ?? c);
export function parseLine(line) {
  let rest = line, tags = {};
  if (rest.startsWith("@")) {
    const sp = rest.indexOf(" ");
    for (const kv of rest.slice(1, sp).split(";")) { const i = kv.indexOf("="); tags[i < 0 ? kv : kv.slice(0, i)] = i < 0 ? "" : unescapeTag(kv.slice(i + 1)); }
    rest = rest.slice(sp + 1);
  }
  let prefix = "";
  if (rest.startsWith(":")) { const sp = rest.indexOf(" "); prefix = rest.slice(1, sp); rest = rest.slice(sp + 1); }
  const ti = rest.indexOf(" :");
  const head = (ti < 0 ? rest : rest.slice(0, ti)).split(" ").filter(Boolean);
  return { tags, prefix, cmd: head[0] || "", params: head.slice(1), text: ti < 0 ? "" : rest.slice(ti + 2) };
}

/** A chat message as RetroDuck uses it (all strings cleaned and capped). null for anything that isn't one. */
export function toMessage(p) {
  if (p.cmd !== "PRIVMSG") return null;
  const t = p.tags, login = (p.prefix.split("!")[0] || "").toLowerCase();
  let text = p.text;
  const action = /^\x01ACTION (.*)\x01$/.exec(text); if (action) text = action[1];
  const badges = String(t.badges || "").split(",").map(b => b.split("/")[0]).filter(Boolean);
  const name = clean(t["display-name"] || login, 25);
  if (!name || !login) return null;
  return {
    id: /^[0-9a-f-]{8,64}$/i.test(t.id || "") ? t.id.toLowerCase() : "",
    user: login.replace(/[^a-z0-9_]/g, "").slice(0, 25), name, text: clean(text, 300),
    color: /^#[0-9a-f]{6}$/i.test(t.color || "") ? t.color : "",
    mod: badges.includes("moderator") || badges.includes("broadcaster"), broadcaster: badges.includes("broadcaster"),
    sub: badges.includes("subscriber") || badges.includes("founder"), vip: badges.includes("vip"),
    bits: Math.max(0, Math.min(1e6, parseInt(t.bits, 10) || 0)),
    reward: /^[0-9a-f-]{8,64}$/i.test(t["custom-reward-id"] || "") ? t["custom-reward-id"].toLowerCase() : "",
    highlighted: t["msg-id"] === "highlighted-message", me: !!action,
  };
}

export class TwitchChat {
  constructor({ channel, onMessage, onState, onRemove }) {
    this.channel = cleanChannel(channel);
    this.onMessage = onMessage || (() => {}); this.onState = onState || (() => {}); this.onRemove = onRemove || (() => {});
    this.ws = null; this.closed = false; this.wait = 2000; this.state = "off"; this.timer = null; this.pingT = null;
    if (this.channel) this._connect();
  }
  _set(state, why = "") { this.state = state; this.why = why; this.onState(state, why); }
  _connect() {
    if (this.closed) return;
    this._set("connecting");
    let ws;
    try { ws = this.ws = new WebSocket(URL_IRC, { handshakeTimeout: 10000, maxPayload: 256 * 1024 }); }
    catch (e) { return this._retry(e.message); }
    let alive = Date.now();
    ws.on("open", () => {
      ws.send("CAP REQ :twitch.tv/tags twitch.tv/commands");
      ws.send(`NICK justinfan${10000 + Math.floor(Math.random() * 89999)}`);
      ws.send(`JOIN #${this.channel}`);
      // Twitch PINGs about every 5 min; no traffic for 6 min = dead connection.
      this.pingT = setInterval(() => { if (Date.now() - alive > 6 * 60e3) { try { ws.terminate(); } catch {} } }, 30e3);
    });
    ws.on("message", buf => {
      alive = Date.now();
      for (const line of String(buf).split("\r\n")) {
        if (!line) continue;
        if (line.startsWith("PING")) { try { ws.send("PONG" + line.slice(4)); } catch {} continue; }
        let p; try { p = parseLine(line); } catch { continue; }
        if (p.cmd === "ROOMSTATE" || (p.cmd === "JOIN" && p.prefix.startsWith("justinfan"))) { if (this.state !== "live") { this.wait = 2000; this._set("live"); } continue; }
        if (p.cmd === "RECONNECT") { try { ws.terminate(); } catch {} continue; }
        // Moderation: a deleted message (CLEARMSG), a timed-out / banned user (CLEARCHAT with a name) or a cleared
        // chat (CLEARCHAT alone) is taken off the overlay too.
        if (p.cmd === "CLEARMSG") { const id = String(p.tags["target-msg-id"] || "").toLowerCase(); if (/^[0-9a-f-]{8,64}$/.test(id)) try { this.onRemove({ id }); } catch {} continue; }
        if (p.cmd === "CLEARCHAT") {
          const who = p.text.trim().toLowerCase().replace(/[^a-z0-9_]/g, "").slice(0, 25);
          try { this.onRemove(who ? { user: who } : { all: true }); } catch {}
          continue;
        }
        if (p.cmd === "NOTICE" && /msg_channel_suspended|msg_banned/i.test(p.tags["msg-id"] || "")) { this._set("error", "That channel isn't available."); }
        const m = toMessage(p);
        if (m) try { this.onMessage(m); } catch {}
      }
    });
    ws.on("error", () => {});
    ws.on("close", () => { clearInterval(this.pingT); if (!this.closed) this._retry("Lost the connection to Twitch chat."); });
  }
  _retry(why) {
    if (this.closed) return;
    this._set("retrying", why);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this._connect(), this.wait);
    this.wait = Math.min(this.wait * 2, 60000);
  }
  close() { this.closed = true; clearTimeout(this.timer); clearInterval(this.pingT); try { this.ws?.terminate(); } catch {} this._set("off"); }
}
