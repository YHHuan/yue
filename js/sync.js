/* 揪團排時間：共用資料層。
   資料先在瀏覽器用連結裡的密鑰加密（AES-256-GCM），再以簽章事件存到數個公開 Nostr 中繼站。
   中繼站只看得到密文、團碼雜湊、公鑰與時間。瀏覽器與 Node 都能載入（Node 需傳入 WebSocket 與 nostr-tools）。 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.GCSync = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";
  const KIND = 30078;                       // NIP-78：應用程式自訂資料（可取代事件）
  const te = new TextEncoder(), td = new TextDecoder();
  const subtle = () => globalThis.crypto.subtle;

  const toHex = b => Array.from(b, x => x.toString(16).padStart(2, "0")).join("");
  const fromHex = s => { if (!/^([0-9a-f]{2})*$/i.test(s)) throw new Error("hex"); const o = new Uint8Array(s.length / 2); for (let i = 0; i < o.length; i++) o[i] = parseInt(s.substr(i * 2, 2), 16); return o; };
  const b64 = b => { let s = ""; for (const x of b) s += String.fromCharCode(x); return btoa(s); };
  const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  const b64u = b => b64(b).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const unb64u = s => { s = s.replace(/-/g, "+").replace(/_/g, "/"); while (s.length % 4) s += "="; return unb64(s); };
  const concat = (...arrs) => { const o = new Uint8Array(arrs.reduce((n, a) => n + a.length, 0)); let p = 0; for (const a of arrs) { o.set(a, p); p += a.length; } return o; };
  const sha256 = async bytes => new Uint8Array(await subtle().digest("SHA-256", bytes));
  const randomBytes = n => globalThis.crypto.getRandomValues(new Uint8Array(n));

  /* 管理者公鑰的指紋（16 位元組）：放進連結，用來確認「設定」真的是發起人簽的 */
  const fingerprint = async pubkeyHex => toHex((await sha256(fromHex(pubkeyHex))).slice(0, 16));

  /* 連結代碼 = base64url( 16 位元組隨機密鑰 ‖ 16 位元組管理者公鑰指紋 ) */
  async function newLink(adminPubkeyHex) {
    return b64u(concat(randomBytes(16), fromHex(await fingerprint(adminPubkeyHex))));
  }
  async function openLink(code) {
    let raw; try { raw = unb64u(String(code || "").trim()); } catch (e) { throw new Error("連結不完整"); }
    if (raw.length !== 32) throw new Error("連結不完整");
    const secret = raw.slice(0, 16), fp = toHex(raw.slice(16));
    const tag = toHex(await sha256(concat(te.encode("gc1/tag/"), secret))).slice(0, 32);     // 公開，用來查詢
    const keyBytes = await sha256(concat(te.encode("gc1/enc/"), secret));                    // 不公開，用來加解密
    const encKey = await subtle().importKey("raw", keyBytes, "AES-GCM", false, ["encrypt", "decrypt"]);
    return { code, fp, tag, encKey };
  }

  /* 每次加密都用新的隨機 IV；d 標籤當附加驗證資料，密文不能被搬到別的位址重用 */
  async function encrypt(key, obj, aad) {
    const iv = randomBytes(12);
    const ct = new Uint8Array(await subtle().encrypt({ name: "AES-GCM", iv, additionalData: te.encode(aad) }, key, te.encode(JSON.stringify(obj))));
    return b64(concat(iv, ct));
  }
  async function decrypt(key, text, aad) {
    const raw = unb64(text);
    const pt = await subtle().decrypt({ name: "AES-GCM", iv: raw.slice(0, 12), additionalData: te.encode(aad) }, key, raw.slice(12));
    return JSON.parse(td.decode(pt));
  }

  const dTag = (ctx, type) => "gc1:" + ctx.tag + (type === "cfg" ? ":cfg" : "");
  const filterFor = ctx => ({ kinds: [KIND], "#t": [ctx.tag], limit: 500 });

  /* type: "cfg"（設定，只有發起人）或 "r"（個人回覆） */
  async function makeEvent(tools, ctx, sk, type, obj, createdAt) {
    const d = dTag(ctx, type);
    const content = await encrypt(ctx.encKey, obj, d);
    return tools.finalizeEvent({ kind: KIND, created_at: createdAt, tags: [["d", d], ["t", ctx.tag]], content }, sk);
  }
  /* 驗章、解密、確認身分。任何一步不對就回 null。 */
  async function openEvent(tools, ctx, ev) {
    try {
      if (!ev || ev.kind !== KIND || typeof ev.content !== "string" || ev.content.length > 80000 || !Array.isArray(ev.tags)) return null;
      const d = (ev.tags.find(t => t[0] === "d") || [])[1];
      const type = d === dTag(ctx, "cfg") ? "cfg" : d === dTag(ctx, "r") ? "r" : null;
      if (!type) return null;
      if (!Number.isInteger(ev.created_at) || ev.created_at > Date.now() / 1000 + 900) return null;   // 不接受「未來」的事件
      if (!tools.verifyEvent(ev)) return null;
      if (type === "cfg" && (await fingerprint(ev.pubkey)) !== ctx.fp) return null;                   // 設定只認發起人
      const obj = await decrypt(ctx.encKey, ev.content, d);
      if (!obj || typeof obj !== "object") return null;
      return { type, obj, pubkey: ev.pubkey, at: ev.created_at, id: ev.id };
    } catch (e) { return null; }
  }
  /* 兩個同位址事件誰比較新：時間大者；同秒取 id 較小者（與中繼站規則一致） */
  const newer = (a, b) => !b || a.created_at > b.created_at || (a.created_at === b.created_at && a.id < b.id);

  /* ========= 多中繼站連線 ========= */
  class Pool {
    constructor(urls, opts) {
      this.WS = opts.WebSocket || globalThis.WebSocket;
      this.filter = opts.filter;
      this.onevent = opts.onevent || (() => { });
      this.onstatus = opts.onstatus || (() => { });
      this.known = opts.known || (() => []);                 // 目前本機認定的最新事件，用來補送給缺資料的站
      this.relays = urls.map(url => ({ url, ws: null, open: false, eose: false, everOpen: false, failed: 0, seen: new Set(), timer: null }));
      this.acks = new Map();
      this.closed = false;
      this.sub = "gc" + Math.random().toString(36).slice(2, 8);
    }
    start() { for (const r of this.relays) this._connect(r); return this; }
    status() {
      const open = this.relays.filter(r => r.open).length;
      const settled = this.relays.every(r => r.eose || r.failed > 0);      // 每一站都已回完舊資料，或至少失敗過一次
      return { open, total: this.relays.length, ready: this.relays.filter(r => r.open && r.eose).length, settled };
    }
    seenCount(id) { return this.relays.filter(r => r.seen.has(id)).length; }
    _connect(r) {
      if (this.closed) return;
      clearTimeout(r.timer);
      let ws; try { ws = new this.WS(r.url); } catch (e) { r.failed++; return this._retry(r); }
      r.ws = ws; r.eose = false;
      ws.onopen = () => { r.open = true; r.everOpen = true; r.tries = 0; try { ws.send(JSON.stringify(["REQ", this.sub, this.filter])); } catch (e) { } this.onstatus(this.status()); };
      ws.onmessage = m => this._msg(r, typeof m.data === "string" ? m.data : String(m.data));
      ws.onerror = () => { };
      ws.onclose = () => { if (r.ws !== ws) return; r.open = false; r.ws = null; r.failed++; this.onstatus(this.status()); this._retry(r); };
    }
    _retry(r) {
      if (this.closed) return;
      r.tries = (r.tries || 0) + 1;
      r.timer = setTimeout(() => this._connect(r), Math.min(60000, 1500 * 2 ** Math.min(r.tries, 6)));
    }
    _msg(r, data) {
      let d; try { d = JSON.parse(data); } catch (e) { return; }
      if (!Array.isArray(d)) return;
      if (d[0] === "EVENT" && d[2] && typeof d[2].id === "string") { r.seen.add(d[2].id); this.onevent(d[2], r.url); }
      else if (d[0] === "EOSE") { if (!r.eose) { r.eose = true; this._heal(r); this.onstatus(this.status()); } }
      else if (d[0] === "CLOSED") { r.failed++; this.onstatus(this.status()); }
      else if (d[0] === "OK") {
        if (d[2]) r.seen.add(d[1]);
        const a = this.acks.get(d[1]);
        if (a) { if (d[2]) a.ok.add(r.url); else a.fail.push(r.url + "：" + (d[3] || "拒絕")); a.check(); }
        this.onstatus(this.status());
      }
    }
    /* 這一站沒有的最新事件，補送給它（中繼站會自己擋掉比較舊的） */
    _heal(r) {
      let n = 0;
      for (const ev of this.known()) if (!r.seen.has(ev.id) && n < 80) { try { r.ws.send(JSON.stringify(["EVENT", ev])); n++; } catch (e) { } }
    }
    /* 送到所有連線中的站。回傳 {ok:[站台], fail:[原因]}；一站都沒收到時 ok 為空，之後連上會自動補送。 */
    publish(ev, { timeout = 8000, settle = 1500 } = {}) {
      return new Promise(resolve => {
        const a = { ok: new Set(), fail: [], done: false, t1: null, t2: null };
        const finish = () => { if (a.done) return; a.done = true; clearTimeout(a.t1); clearTimeout(a.t2); this.acks.delete(ev.id); resolve({ ok: [...a.ok], fail: a.fail }); };
        a.check = () => {
          const openN = this.relays.filter(r => r.open).length;
          if (openN > 0 && a.ok.size + a.fail.length >= openN) return finish();
          if (a.ok.size && !a.t2) a.t2 = setTimeout(finish, settle);
        };
        a.t1 = setTimeout(finish, timeout);
        this.acks.set(ev.id, a);
        for (const r of this.relays) if (r.open) { try { r.ws.send(JSON.stringify(["EVENT", ev])); } catch (e) { } }
      });
    }
    /* 回到前景或網路恢復時，立刻重連斷掉的站 */
    kick() { for (const r of this.relays) if (!r.open && !r.ws) { r.tries = 0; this._connect(r); } }
    close() { this.closed = true; for (const r of this.relays) { clearTimeout(r.timer); try { r.ws && r.ws.close(); } catch (e) { } } }
  }

  return { KIND, toHex, fromHex, b64u, unb64u, fingerprint, newLink, openLink, encrypt, decrypt, makeEvent, openEvent, newer, filterFor, dTag, Pool };
});
