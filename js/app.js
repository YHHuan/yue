/* 揪團排時間：畫面與狀態。純邏輯在 logic.js，加密同步在 sync.js。 */
"use strict";
const L = GCLogic, G = GCSync, T = window.NostrTools;
const { WD, pad, ymd, parseYmd, addDays, hm, md, esc, uid } = L;
const CFG = Object.assign({ GOOGLE_CLIENT_ID: "", SHORTCUT_URL: "", SHORTCUT_NAME: "揪團讀行事曆", RELAYS: [] }, window.GC_CONFIG || {});

const SLOT = 30; // 分鐘
const ST = { FREE: 0, FLEX: 1, FIXED: 2, BUSY: 3, UNKNOWN: 4 };
const ST_NAME = ["可以", "可以喬", "不行", "不行", "沒回報"];
const ST_CLS = ["free", "flex", "fixed", "busy", "busy"];
const LEVELS = [
  { lv: 1, name: "只分享能不能來", see: "別人只看到「可以」或「不行」。你標成「可以喬」的時段也會顯示成不行。" },
  { lv: 2, name: "也分享可以喬的時段", see: "別人會看到哪些時段你「可以喬」，推薦時可能會請你確認能不能調整。" }];
const DUR_NAME = { 30: "30 分", 60: "1 小時", 90: "1.5 小時", 120: "2 小時", 180: "3 小時", 240: "4 小時" };
const MECOL = ["var(--surface)", "color-mix(in oklab, var(--flex) 55%, var(--surface))", "color-mix(in oklab, var(--fixed) 60%, var(--surface))", "color-mix(in oklab, var(--fixed) 60%, var(--surface))", "var(--sunk)"];
const UA = navigator.userAgent || "";
const IN_APP = /\bLine\/|FBAN|FBAV|FB_IAB|Instagram|MicroMessenger/i.test(UA);
const IS_IOS = /iPhone|iPad|iPod/.test(UA) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const MY_TZ = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch (e) { return ""; } })();

const $ = id => document.getElementById(id);
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } }
};
/* 內容沒變就不重建，否則輸入框失焦觸發重畫時，正在按的那一下會落在被換掉的元素上而失效 */
function setHTML(el, html) { if (el._html !== html) { el.innerHTML = html; el._html = html; } }
function toast(msg) { const t = $("toast"); t.textContent = msg; t.hidden = false; clearTimeout(toast._t); toast._t = setTimeout(() => t.hidden = true, 3200); }
async function copyText(text, fallbackEl, okMsg) {
  try { await navigator.clipboard.writeText(text); toast(okMsg || "已複製"); }
  catch (e) { if (fallbackEl) { fallbackEl.hidden = false; fallbackEl.value = text; fallbackEl.select(); } toast("無法自動複製，已幫你選好文字，請手動複製"); }
}
function ago(t) { if (!t) return ""; const m = Math.round((Date.now() - t) / 60000); return m < 1 ? "剛剛" : m < 60 ? `${m} 分鐘前` : m < 1440 ? `${Math.round(m / 60)} 小時前` : `${Math.round(m / 1440)} 天前`; }

/* ========= 狀態 ========= */
let MODE = "home";            // home | poll | demo
let S = null;                 // {poll, me, people}：畫面用的資料
let R = null;                 // 揪團執行期：金鑰、設定、回覆、連線
let demoFinal = null;
let view = "group", weekIdx = 0, brush = 2, picked = null, selCell = null, stage = null;
let painting = false, paintedAny = false, renderQueued = false;
const today = new Date(); today.setHours(0, 0, 0, 0);

const isAdmin = () => MODE === "demo" || !!(R && R.admin);
const getFinal = () => MODE === "demo" ? demoFinal : (R && R.cfg ? R.cfg.final : null);
const inviteUrl = () => location.origin + location.pathname + "?openExternalBrowser=1#g=" + R.code;

/* ========= 時段網格 ========= */
function days() { const s = parseYmd(S.poll.start); const n = S.poll.weeks * 7; const out = []; for (let i = 0; i < n; i++) { const d = addDays(s, i); const wd = d.getDay(); const we = wd === 0 || wd === 6; if (S.poll.wd === "wk" && we) continue; if (S.poll.wd === "we" && !we) continue; out.push(d); } return out; }
function allDays() { const s = parseYmd(S.poll.start); return Array.from({ length: S.poll.weeks * 7 }, (_, i) => addDays(s, i)); }
function slotsPerDay() { return Math.max(1, (S.poll.de - S.poll.ds) * 60 / SLOT); }
function slotMs(d, i) { const min = S.poll.ds * 60 + i * SLOT; return new Date(d.getFullYear(), d.getMonth(), d.getDate(), Math.floor(min / 60), min % 60).getTime(); }
function key(d, i) { return `${ymd(d)}@${hm(S.poll.ds * 60 + i * SLOT)}`; }
function pollWindow() { const s = parseYmd(S.poll.start); return { from: s.getTime(), to: addDays(s, S.poll.weeks * 7).getTime() }; }

/* 某人在某格的「原始」狀態（只有本人看得到的版本） */
function rawCell(p, d, i) {
  const k = key(d, i);
  if (p.paint && k in p.paint) return { st: p.paint[k], title: p.paint[k] ? "（手動標記）" : null };
  if (p.remote) {
    const cv = p.cover, mins = S.poll.ds * 60 + i * SLOT, dd = ymd(d);
    if (!cv || dd < cv.d0 || dd > cv.d1 || mins < cv.ds * 60 || mins + SLOT > cv.de * 60) return { st: ST.UNKNOWN };
    const r = p.remote[k]; return r ? { st: r } : { st: 0 };
  }
  const s = slotMs(d, i), e = s + SLOT * 60000;
  let best = { st: 0 };
  for (const ev of p.events) {
    if (ev.level <= 0) continue;
    if (ev.s < e && ev.e > s && ev.level > best.st) best = { st: ev.level, title: ev.title };
  }
  return best;
}
/* 套上分享層級：別人眼中的版本。行程名稱永遠不離開本機。 */
function maskCell(c, lv) {
  if (c.st === 0) return { st: 0 };
  if (lv <= 1) return { st: ST.BUSY };
  return { st: c.st };
}
/* 排推薦一律用「別人看得到的版本」，每個人裝置上算出來的結果才會一樣 */
function seenCell(p, d, i) { const c = rawCell(p, d, i); return p.remote ? c : maskCell(c, p.privacy); }
function everyone() { return [S.me, ...S.people]; }

/* ========= 回覆內容：逐格狀態的 RLE，送出前就套好分享層級 ========= */
function buildPayload() {
  const lv = S.me.privacy; const n = slotsPerDay(); const runs = []; let last = null;
  for (const d of allDays()) for (let i = 0; i < n; i++) {
    const st = maskCell(rawCell(S.me, d, i), lv).st;
    if (last && last[1] === st) last[0]++; else { last = [1, st]; runs.push(last); }
  }
  return { v: 1, n: S.me.name.trim().slice(0, 20), p: lv, d0: S.poll.start, days: S.poll.weeks * 7, ds: S.poll.ds, de: S.poll.de, r: runs };
}
const payloadSig = o => JSON.stringify([o.n, o.p, o.d0, o.days, o.ds, o.de, o.r]);
function decodePayload(P) {
  const int = (x, lo, hi) => Number.isInteger(x) && x >= lo && x <= hi;
  const bad = () => { throw new Error("bad payload"); };
  if (!P || P.v !== 1 || !int(P.p, 1, 2) || !/^\d{4}-\d{2}-\d{2}$/.test(P.d0 || "") || !int(P.ds, 0, 23) || !int(P.de, 1, 24) || P.de <= P.ds || !int(P.days, 1, 62) || !Array.isArray(P.r)) bad();
  const remote = {}; const d0 = parseYmd(P.d0); const n = (P.de - P.ds) * 60 / SLOT; const total = P.days * n;
  let idx = 0;
  for (const run of P.r) {
    if (!Array.isArray(run) || !int(run[0], 1, total) || !int(run[1], 0, 3)) bad();
    const [len, st] = run;
    if (idx + len > total) bad();
    for (let j = 0; j < len; j++, idx++) {
      if (!st) continue;
      const d = addDays(d0, Math.floor(idx / n)); const min = P.ds * 60 + (idx % n) * SLOT;
      remote[`${ymd(d)}@${hm(min)}`] = st;
    }
  }
  if (idx !== total) bad();
  return { name: String(P.n || "").trim().slice(0, 20) || "沒寫名字", privacy: P.p, remote, cover: { d0: P.d0, d1: ymd(addDays(d0, P.days - 1)), ds: P.ds, de: P.de } };
}
function cleanCfg(c) {
  const int = (x, lo, hi) => Number.isInteger(x) && x >= lo && x <= hi;
  if (!c || c.v !== 1 || typeof c.title !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(c.start || "") || !int(c.weeks, 1, 8) || !int(c.ds, 0, 23) || !int(c.de, 1, 24) || c.de <= c.ds || !int(c.dur, 30, 480) || c.dur % SLOT || !["all", "wk", "we"].includes(c.wd)) return null;
  const roles = {}; if (c.roles && typeof c.roles === "object") for (const [k, v] of Object.entries(c.roles).slice(0, 200)) if (/^[0-9a-f]{64}$/.test(k) && v === "opt") roles[k] = "opt";
  const hidden = Array.isArray(c.hidden) ? c.hidden.filter(x => /^[0-9a-f]{64}$/.test(x)).slice(0, 200) : [];
  const f = c.final; const final = f && /^\d{4}-\d{2}-\d{2}$/.test(f.d || "") && int(f.m, 0, 1439) && int(f.dur, 30, 480) ? { d: f.d, m: f.m, dur: f.dur } : null;
  return { v: 1, title: c.title.slice(0, 60) || "揪團", start: c.start, weeks: c.weeks, ds: c.ds, de: c.de, dur: c.dur, wd: c.wd, tz: typeof c.tz === "string" ? c.tz.slice(0, 60) : "", roles, hidden, final };
}

/* ========= 排序：先排除必到者不行的，再依序比 ========= */
/* 必到者有人不行 → 必到者要喬的人數 → 選擇性成員來不了的人數 → 全體要喬的人數 */
function rank(st) { return st === ST.FREE ? 0 : st === ST.FLEX ? 1 : 2; }
function evaluate(d, i0, k, cache) {
  const who = []; let reqNo = 0, reqFlex = 0, optNo = 0, allFlex = 0;
  for (const p of everyone()) {
    let worst = { st: 0 };
    for (let i = i0; i < i0 + k; i++) { const c = cache(p, d, i); if (rank(c.st) > rank(worst.st)) worst = c; }
    const r = rank(worst.st), req = p.role === "req";
    if (r === 2) { if (req) reqNo++; else optNo++; }
    if (r === 1) { allFlex++; if (req) reqFlex++; }
    who.push({ p, c: worst });
  }
  return { key: [reqNo, reqFlex, optNo, allFlex], ok: reqNo === 0, who };
}
function cmpKey(a, b) { for (let j = 0; j < a.key.length; j++) if (a.key[j] !== b.key[j]) return a.key[j] - b.key[j]; return (a.d - b.d) || a.i - b.i; }
function makeCache() {
  const m = new Map();
  return (p, d, i) => { const kk = p.id + "|" + key(d, i); let v = m.get(kk); if (!v) { v = seenCell(p, d, i); m.set(kk, v); } return v; };
}
function recommend() {
  const cache = makeCache(); const k = Math.ceil(S.poll.dur / SLOT); const n = slotsPerDay();
  const now = Date.now(); const cands = [];
  for (const d of days()) for (let i = 0; i + k <= n; i++) {
    if (slotMs(d, i) < now) continue;
    cands.push({ d, i, k, ...evaluate(d, i, k, cache) });
  }
  cands.sort(cmpKey);
  const feasible = cands.some(c => c.ok);
  const chosen = []; const perDay = {};
  for (const c of cands) {
    if (feasible && !c.ok) break;
    const dk = ymd(c.d);
    if ((perDay[dk] || 0) >= 2) continue;
    if (chosen.some(x => ymd(x.d) === dk && x.i < c.i + c.k && c.i < x.i + x.k)) continue;
    chosen.push(c); perDay[dk] = (perDay[dk] || 0) + 1;
    if (chosen.length >= 6) break;
  }
  const perfectDays = new Set(cands.filter(c => c.key.every(x => x === 0)).map(c => ymd(c.d))).size;
  return { chosen, feasible, total: cands.length, perfectDays, cache };
}
function explain(c) {
  const nm = w => w.p.name || "你";
  const flexAll = c.who.filter(w => w.c.st === ST.FLEX).map(nm);
  const noOpt = c.who.filter(w => w.p.role !== "req" && rank(w.c.st) === 2).map(nm);
  const noReq = c.who.filter(w => w.p.role === "req" && rank(w.c.st) === 2).map(nm);
  const bits = [];
  if (noReq.length) bits.push(`必到的 ${noReq.join("、")} 不行或沒回報`);
  if (flexAll.length) bits.push(`需 ${flexAll.length} 人確認能否調整：${flexAll.join("、")}`);
  if (noOpt.length) bits.push(`${noOpt.join("、")}（選擇性）來不了或沒回報`);
  if (!bits.length) return { tier: 0, label: "全員可以", text: "每個人都可以，不用任何人調整" };
  return { tier: noReq.length ? 2 : 1, label: noReq.length ? "缺必到者" : flexAll.length ? "待確認" : "少選擇性成員", text: bits.join("；") };
}
function fmtSlot(d, startMin, dur) { return `${WD[d.getDay()]} ${md(d)} ${hm(startMin)}–${hm(startMin + dur)}`; }
const fmtCand = c => fmtSlot(c.d, S.poll.ds * 60 + c.i * SLOT, S.poll.dur);

/* ========= 首頁 ========= */
function fillHours(id, from, to, v) { const el = $(id); if (!el.options.length) for (let h = from; h <= to; h++) { const o = document.createElement("option"); o.value = h; o.textContent = `${pad(h)}:00`; el.appendChild(o); } el.value = v; }
function indexList() { const x = store.get("gc:index"); return Array.isArray(x) ? x : []; }
function indexPut(code, title, admin) {
  const list = indexList().filter(x => x.code !== code);
  list.unshift({ code, title, admin: !!admin, at: Date.now() });
  store.set("gc:index", list.slice(0, 30));
}
function bootHome() {
  MODE = "home"; $("view-home").hidden = false; document.title = "揪團排時間";
  fillHours("c-ds", 6, 21, 9); fillHours("c-de", 9, 24, 22);
  $("c-start").value = ymd(today); $("c-start").min = ymd(addDays(today, -1));
  const last = store.get("gc:name"); if (typeof last === "string") $("c-name").value = last;
  const list = indexList();
  $("mine-wrap").hidden = !list.length;
  $("mine").innerHTML = list.map((x, ix) => `<li><a href="#g=${esc(x.code)}">${esc(x.title || "揪團")}</a><span class="small muted" style="white-space:nowrap">${x.admin ? "你發起的 · " : ""}${ago(x.at)}開過 <button type="button" class="x" data-rm="${ix}" aria-label="從清單移除">×</button></span></li>`).join("");
  $("mine").querySelectorAll("[data-rm]").forEach(b => b.onclick = () => { const l = indexList(); l.splice(+b.dataset.rm, 1); store.set("gc:index", l); bootHome(); });
  $("create").onsubmit = async e => {
    e.preventDefault();
    const title = $("c-title").value.trim(), name = $("c-name").value.trim();
    if (!title || !name) return;
    let ds = +$("c-ds").value, de = +$("c-de").value; if (de <= ds) de = Math.min(24, ds + 1);
    $("c-go").disabled = true;
    try {
      const sk = T.generateSecretKey(), pk = T.getPublicKey(sk);
      const code = await G.newLink(pk); const ctx = await G.openLink(code);
      const cfg = cleanCfg({ v: 1, title, start: $("c-start").value || ymd(today), weeks: +$("c-weeks").value, ds, de, dur: +$("c-dur").value, wd: $("c-wd").value, tz: MY_TZ, roles: {}, hidden: [], final: null });
      if (!cfg) throw new Error("設定有誤");
      store.set("gc:p:" + ctx.tag, { code, sk: G.toHex(sk), me: { name, privacy: 1, events: [], paint: {} }, sent: null, events: [], cfg, cfgPending: true });
      store.set("gc:name", name); indexPut(code, title, true);
      location.hash = "g=" + code;       // 會觸發重新載入，進到揪團頁
    } catch (err) { $("c-go").disabled = false; toast("建立失敗：" + err.message); }
  };
}

/* ========= 示範 ========= */
function demoPeople(mon) {
  const at = (dayOff, h, m, durMin, title, level) => { const d = addDays(mon, dayOff); const s = new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, m).getTime(); return { id: uid(), s, e: s + durMin * 60000, title, level }; };
  const weekly = (wd, h, m, dur, title, level, weeks = 6) => Array.from({ length: weeks }, (_, k) => at(k * 7 + wd, h, m, dur, title, level));
  const P = (name, role, privacy, hoursAgo, evs) => ({ id: uid(), name, role, privacy, events: evs.flat(), paint: {}, at: Date.now() - hoursAgo * 3600000 });
  return [
    P("小美", "req", 2, 9, [weekly(0, 9, 0, 180, "病理學", 2), weekly(2, 13, 0, 180, "實驗課", 2), weekly(3, 18, 30, 120, "家教", 1), weekly(1, 19, 0, 120, "社團", 1), weekly(4, 10, 0, 120, "專題討論", 2), [at(5, 10, 0, 480, "研討會", 2), at(12, 14, 0, 180, "牙醫", 1)]]),
    P("阿哲", "req", 1, 4, [weekly(0, 13, 0, 240, "值班", 2), weekly(2, 8, 0, 240, "值班", 2), weekly(4, 18, 0, 180, "打工", 2), weekly(5, 9, 0, 300, "打工", 1), [at(3, 19, 0, 120, "聚餐", 1)]]),
    P("小安", "opt", 2, 3, [weekly(1, 9, 0, 180, "統計學", 2), weekly(3, 9, 0, 180, "統計學", 2), weekly(1, 18, 0, 120, "健身", 1), weekly(3, 18, 0, 120, "健身", 1), weekly(6, 14, 0, 180, "家族聚會", 1)]),
    P("柏翰", "opt", 2, 1, [weekly(0, 18, 0, 180, "實習", 2), weekly(2, 18, 0, 180, "實習", 2), weekly(4, 13, 0, 240, "上課", 2), [at(5, 9, 0, 600, "出遊", 1), at(6, 9, 0, 600, "出遊", 1)]]),
  ];
}
function bootDemo() {
  MODE = "demo"; $("view-poll").hidden = false;
  const mon = addDays(today, ((8 - today.getDay()) % 7) || 7);
  S = { poll: { title: "Poster 練習＋聚餐（示範）", start: ymd(mon), weeks: 4, ds: 9, de: 22, dur: 90, wd: "all" },
    me: { id: "me", name: "我", role: "req", privacy: 2, events: [], paint: {} }, people: demoPeople(mon) };
  wirePoll(); renderAll();
}

/* ========= 揪團：載入、同步 ========= */
function showLoading(h, p, retry) { $("loading-h").textContent = h; $("loading-p").textContent = p; $("loading-retry").hidden = !retry; }
async function bootPoll(code, adminParam) {
  MODE = "poll"; $("view-poll").hidden = false;
  $("loading").hidden = false; $("poll-body").hidden = true; $("share-box").hidden = true;
  let ctx;
  try { ctx = await G.openLink(code); }
  catch (e) { showLoading("這個連結不完整", "請回到群組，重新複製完整的邀請連結再開一次。", false); return; }
  const lk = "gc:p:" + ctx.tag;
  let local = store.get(lk);
  if (!local || typeof local.sk !== "string") local = { code, sk: G.toHex(T.generateSecretKey()), me: { name: typeof store.get("gc:name") === "string" ? store.get("gc:name") : "", privacy: 1, events: [], paint: {} }, sent: null, events: [], cfg: null };
  if (adminParam) {      // 管理連結：把發起人金鑰裝到這台裝置
    try {
      const sk = G.unb64u(adminParam);
      if (await G.fingerprint(T.getPublicKey(sk)) === ctx.fp) { if (local.sk !== G.toHex(sk)) { local.sk = G.toHex(sk); local.sent = null; } toast("這台裝置現在可以管理這個揪團"); }
    } catch (e) { }
    history.replaceState(null, "", location.pathname + location.search + "#g=" + code);
  }
  const sk = G.fromHex(local.sk), pk = T.getPublicKey(sk);
  R = { code, ctx, lk, sk, pk, admin: (await G.fingerprint(pk)) === ctx.fp, cfg: cleanCfg(local.cfg), cfgEv: null, resp: new Map(), pool: null, local, startedAt: Date.now(), notFound: false, timer: null };
  S = { poll: null, me: { id: "me", role: "req", name: "", privacy: 1, events: [], paint: {}, ...(local.me || {}) }, people: [] };
  S.me.id = "me";
  const pending = local.cfgPending ? cleanCfg(local.cfg) : null;      // 發起人改了但還沒送出的設定，不能被快取裡的舊版蓋掉
  for (const ev of Array.isArray(local.events) ? local.events : []) await ingest(ev);
  if (pending && R.admin) R.cfg = pending;
  rebuildS(); wirePoll(); renderAll();
  R.pool = new G.Pool(CFG.RELAYS, {
    filter: G.filterFor(ctx),
    known: () => latestEvents(),
    onevent: async ev => { if (await ingest(ev)) scheduleRefresh(); },
    onstatus: () => { checkNotFound(); renderHeader(); renderNotices(); renderMe(); }
  }).start();
  setTimeout(checkNotFound, 9000);
  if (R.admin && local.cfgPending) publishCfg();
  document.addEventListener("visibilitychange", () => { if (!document.hidden && R.pool) R.pool.kick(); });
  window.addEventListener("online", () => R.pool && R.pool.kick());
}
function latestEvents() { const out = []; if (R.cfgEv) out.push(R.cfgEv); for (const r of R.resp.values()) out.push(r.ev); return out; }
async function ingest(ev) {
  const o = await G.openEvent(T, R.ctx, ev); if (!o) return false;
  if (o.type === "cfg") {
    if (!G.newer(ev, R.cfgEv)) return false;                 // 不接受比手上舊的設定（防止被倒回去）
    const c = cleanCfg(o.obj); if (!c) return false;
    R.cfg = c; R.cfgEv = ev; R.notFound = false;
  } else {
    const cur = R.resp.get(o.pubkey); if (cur && !G.newer(ev, cur.ev)) return false;
    let person = null;
    if (!o.obj.gone) { try { person = decodePayload(o.obj); } catch (e) { return false; } }
    if (R.resp.size >= 80 && !cur) return false;
    R.resp.set(o.pubkey, { ev, at: o.at, obj: o.obj, person });
  }
  return true;
}
function checkNotFound() {
  if (!R || R.cfg) return;
  const st = R.pool ? R.pool.status() : { open: 0, settled: false, ready: 0 };
  const waited = Date.now() - R.startedAt;
  if ((st.settled && st.ready > 0 && waited > 2500) || waited > 9000) { R.notFound = true; renderAll(); }
}
function rebuildS() {
  const c = R.cfg; if (!c) { S.poll = null; return; }
  S.poll = { title: c.title, start: c.start, weeks: c.weeks, ds: c.ds, de: c.de, dur: c.dur, wd: c.wd };
  S.me.role = c.roles[R.pk] === "opt" ? "opt" : "req";
  S.people = [];
  for (const [pk, r] of R.resp) {
    if (pk === R.pk || !r.person || c.hidden.includes(pk)) continue;
    S.people.push({ id: pk, name: r.person.name, role: c.roles[pk] === "opt" ? "opt" : "req", privacy: r.person.privacy, events: [], paint: {}, remote: r.person.remote, cover: r.person.cover, at: r.at * 1000 });
  }
  S.people.sort((a, b) => a.at - b.at);
  weekIdx = Math.min(weekIdx, c.weeks - 1);
}
function saveLocal() {
  if (MODE !== "poll") return;
  R.local.me = { name: S.me.name, privacy: S.me.privacy, events: S.me.events, paint: S.me.paint };
  R.local.cfg = R.cfg; R.local.events = latestEvents(); R.local.code = R.code;
  if (!store.set(R.lk, R.local)) toast("這個瀏覽器存不了資料（可能是無痕模式），關掉分頁後要重填");
  if (R.cfg) indexPut(R.code, R.cfg.title, R.admin);
}
let refreshTimer = null;
function scheduleRefresh() { clearTimeout(refreshTimer); refreshTimer = setTimeout(() => { rebuildS(); saveLocal(); renderAll(); }, 120); }
const nextStamp = last => Math.max(Math.floor(Date.now() / 1000), (last || 0) + 1);

/* 發起人改設定：先改本機、畫面立刻反應，停手 0.7 秒後簽章送出 */
let cfgTimer = null;
function changeCfg(mutate) {
  if (MODE === "demo") { mutate(S.poll); renderAll(); return; }
  if (!R.admin || !R.cfg) return;
  mutate(R.cfg); R.local.cfgPending = true;
  rebuildS(); saveLocal(); renderAll();
  clearTimeout(cfgTimer); cfgTimer = setTimeout(publishCfg, 700);
}
async function publishCfg() {
  if (!R.admin || !R.cfg) return;
  const ev = await G.makeEvent(T, R.ctx, R.sk, "cfg", R.cfg, nextStamp(R.cfgEv && R.cfgEv.created_at));
  R.cfgEv = ev; saveLocal();
  const res = await R.pool.publish(ev);
  if (res.ok.length) { R.local.cfgPending = false; saveLocal(); }
  else toast("設定還沒同步出去，連上線後會自動補送");
  renderHeader(); renderNotices();
}
async function sendResponse(gone) {
  if (MODE !== "poll" || !R.cfg) return;
  if (!gone && !S.me.name.trim()) { toast("先填你的名字，大家才知道是誰"); $("me-name").focus(); return; }
  const obj = gone ? { v: 1, gone: true } : buildPayload();
  const prev = R.resp.get(R.pk);
  $("send-btn").disabled = true;
  const ev = await G.makeEvent(T, R.ctx, R.sk, "r", obj, nextStamp(prev && prev.at));
  R.resp.set(R.pk, { ev, at: ev.created_at, obj, person: null });
  R.local.sent = gone ? null : { sig: payloadSig(obj), at: Date.now(), id: ev.id };
  store.set("gc:name", S.me.name.trim());
  saveLocal(); renderAll();
  const res = await R.pool.publish(ev);
  if (gone) toast(res.ok.length ? "已收回，其他人不會再看到你的時間" : "目前連不上，連上線後會自動收回");
  else toast(res.ok.length ? `已送出，${res.ok.length} 個站台收到` : "目前連不上，先存在這台裝置，連上線後會自動補送");
  renderMe();
}

/* ========= 渲染 ========= */
function renderHeader() {
  if (MODE === "home" || !S) return;
  const p = S.poll;
  $("h-title").textContent = p ? p.title : "揪團排時間";
  document.title = p ? `${p.title}｜揪團排時間` : "揪團排時間";
  if (p) {
    const s = parseYmd(p.start), e = addDays(s, p.weeks * 7 - 1);
    $("h-meta").textContent = `${md(s)}（${WD[s.getDay()]}）–${md(e)}（${WD[e.getDay()]}） · 每天 ${pad(p.ds)}:00–${pad(p.de)}:00 · 一次 ${DUR_NAME[p.dur] || p.dur + " 分"}${p.wd === "wk" ? " · 只看平日" : p.wd === "we" ? " · 只看週末" : ""}`;
  } else $("h-meta").textContent = "";
  const box = $("share-box");
  box.hidden = MODE !== "poll" || !R.cfg;
  if (MODE === "poll" && R.cfg) {
    const st = R.pool ? R.pool.status() : { open: 0, total: 0 };
    const chip = $("sync-chip");
    chip.className = "chip " + (st.open ? "free" : "busy");
    chip.innerHTML = `<span class="dot"></span>${st.open ? "已連線" : "連線中…"}`;
    chip.title = `存放資料的站台：${st.open}/${st.total} 連線中`;
    const text = `【${R.cfg.title}】來填你可以的時間：`;
    $("share-line").href = "https://line.me/R/share?text=" + encodeURIComponent(text + "\n" + inviteUrl());
    $("share-btn").onclick = async () => {
      const url = inviteUrl();
      if (navigator.share) { try { await navigator.share({ title: R.cfg.title, text, url }); return; } catch (e) { if (e && e.name === "AbortError") return; } }
      copyText(text + "\n" + url, null, "邀請連結已複製，貼到群組吧");
    };
  }
}
function renderNotices() {
  const out = [];
  if (MODE === "demo") out.push(`<div class="notice"><span>這是示範，裡面的人和行程都是假的，改什麼都不會存。</span><a class="btn" href="#">開一個真的</a></div>`);
  if (IN_APP) out.push(`<div class="notice bad"><span>你現在是在 LINE／社群 app 的內建瀏覽器裡。請點右上角選單，選「用預設瀏覽器開啟」再填，之後回來改時間才找得到你原本填的。</span></div>`);
  if (MODE === "poll" && R.cfg && R.cfg.tz && MY_TZ && R.cfg.tz !== MY_TZ) out.push(`<div class="notice"><span>這個揪團用的是 ${esc(R.cfg.tz)} 的時間，你的裝置是 ${esc(MY_TZ)}。格子上的時間請當成 ${esc(R.cfg.tz)} 的時間來填；匯入行事曆會差幾個小時，建議手動塗。定案後「加到行事曆」會自動換算成你當地的時間。</span></div>`);
  if (MODE === "poll" && R.cfg && !R.admin && R.cfg.hidden.includes(R.pk)) out.push(`<div class="notice"><span>發起人把你從結果裡拿掉了，所以別人現在看不到你的時間。如果是誤會，請他到「誰回覆了」按「全部放回來」。</span></div>`);
  if (MODE === "poll" && R.cfg && R.admin && R.local.cfgPending && R.pool && !R.pool.status().open) out.push(`<div class="notice"><span>設定還沒同步出去，現在把連結傳給別人會打不開。連上線後會自動送出。</span></div>`);
  $("notices").innerHTML = out.join("");
}
function renderLoading() {
  if (R && R.notFound) {
    const open = R.pool ? R.pool.status().open : 0;
    showLoading(open ? "找不到這個揪團" : "連不上存放資料的站台",
      open ? "可能是連結少了一段，或發起人剛建立、資料還沒同步。請確認連結完整，或稍等一下再試。" : "請確認網路有通；有些學校或公司網路會擋，換行動網路試試。會一直自動重試。", true);
  } else showLoading("正在找這個揪團…", "正在連線到存放資料的站台。");
}
function renderSettings() {
  $("settings-wrap").hidden = !isAdmin();
  if (!isAdmin()) return;
  const p = S.poll;
  const f = (id, v) => { const el = $(id); if (document.activeElement !== el) el.value = v; };
  fillHours("s-ds", 6, 21, p.ds); fillHours("s-de", 9, 24, p.de);
  f("s-title", p.title); f("s-start", p.start); f("s-weeks", p.weeks); f("s-dur", p.dur); f("s-wd", p.wd);
  $("admin-box").hidden = MODE !== "poll";
}
function weekDays() { return allDays().slice(weekIdx * 7, weekIdx * 7 + 7); }
function finalAsPick() {
  const f = getFinal(); if (!f) return null;
  const i = (f.m - S.poll.ds * 60) / SLOT;
  if (!Number.isInteger(i) || i < 0) return null;
  return { d: parseYmd(f.d), i, k: Math.ceil(f.dur / SLOT) };
}
function renderCal(rec) {
  const wdays = weekDays(); const n = slotsPerDay(); const cache = rec.cache; const ppl = everyone();
  const allowed = new Set(days().map(ymd));
  $("w-label").textContent = `第 ${weekIdx + 1}/${S.poll.weeks} 週 · ${md(wdays[0])}–${md(wdays[6])}`;
  $("w-prev").disabled = weekIdx === 0; $("w-next").disabled = weekIdx >= S.poll.weeks - 1;
  const mark = picked || finalAsPick();
  const pickSet = new Map();
  if (mark) for (let i = mark.i; i < mark.i + mark.k; i++) pickSet.set(key(mark.d, i), i === mark.i ? (mark.k === 1 ? "first last" : "first") : i === mark.i + mark.k - 1 ? "last" : "");
  let h = "<thead><tr><th></th>";
  for (const d of wdays) h += `<th class="${ymd(d) === ymd(today) ? "today" : ""}">${WD[d.getDay()]}<span class="d">${md(d)}</span></th>`;
  h += "</tr></thead><tbody>";
  const now = Date.now();
  for (let i = 0; i < n; i++) {
    const min = S.poll.ds * 60 + i * SLOT;
    h += `<tr class="${min % 60 === 0 ? "hr" : "half"}"><td class="t">${min % 60 === 0 ? hm(min) : ""}</td>`;
    for (const d of wdays) {
      const kk = key(d, i); const off = !allowed.has(ymd(d));
      let style = "", cls = "c", title = "";
      if (view === "group") {
        let score = 0, reqBlock = false;
        for (const p of ppl) { const c = cache(p, d, i); if (c.st === 0) score += 1; else if (c.st === ST.FLEX) score += .5; else if (p.role === "req") reqBlock = true; }
        const frac = score / ppl.length;
        style = `background-color:color-mix(in oklab, var(--heat) ${Math.round(frac * frac * 92)}%, var(--surface))`;
        if (reqBlock) cls += " blocked";
        title = `${md(d)} ${hm(min)} · ${Math.round(frac * 100)}% 的人可以`;
      } else {
        const c = view === "pv" ? maskCell(rawCell(S.me, d, i), S.me.privacy) : rawCell(S.me, d, i);
        style = `background-color:${MECOL[c.st]}`;
        title = `${md(d)} ${hm(min)} · ${ST_NAME[c.st]}${view === "me" && c.title ? " · " + c.title : ""}`;
      }
      if (off || slotMs(d, i) < now) cls += " past";
      if (pickSet.has(kk)) cls += " pick " + pickSet.get(kk);
      if (selCell === kk) cls += " sel";
      h += `<td class="${cls}" data-k="${kk}" data-d="${ymd(d)}" data-i="${i}" style="${style}" title="${esc(title)}"></td>`;
    }
    h += "</tr>";
  }
  $("cal").innerHTML = h + "</tbody>";
  $("brushbar").hidden = view !== "me";
  $("cal").classList.toggle("painting-on", view === "me");
  $("legend").innerHTML = view === "group"
    ? `<span>越綠越多人可以 <span class="ramp">${[0, 25, 50, 75, 92].map(p => `<i style="background:color-mix(in oklab, var(--heat) ${p}%, var(--surface))"></i>`).join("")}</span></span><span><span class="sw" style="background-image:repeating-linear-gradient(135deg, color-mix(in oklab,var(--fixed) 40%,transparent) 0 2px, transparent 2px 5px)"></span>必到的人不行或沒回報</span><span><span class="sw" style="border:2px solid var(--fg)"></span>${getFinal() && !picked ? "定案的時段" : "選中的時段"}</span><span>點格子看誰可以</span>`
    : `<span><span class="sw" style="background:var(--surface)"></span>可以</span><span><span class="sw" style="background:${MECOL[1]}"></span>可以喬</span><span><span class="sw" style="background:${MECOL[2]}"></span>不行</span><span>${view === "pv" ? `別人看到的就是這樣（${LEVELS[S.me.privacy - 1].name}），沒有任何行程名稱` : "這是你自己的完整版本，只有你看得到"}</span>`;
  $("v-group").setAttribute("aria-pressed", view === "group"); $("v-me").setAttribute("aria-pressed", view === "me"); $("v-pv").setAttribute("aria-pressed", view === "pv");
}
function renderDetail(rec) {
  const el = $("detail");
  if (!selCell || view !== "group") { el.hidden = true; return; }
  const [ds, t] = selCell.split("@"); const d = parseYmd(ds);
  const [hh, mm] = t.split(":").map(Number); const i = ((hh * 60 + mm) - S.poll.ds * 60) / SLOT;
  if (!Number.isInteger(i) || i < 0 || i >= slotsPerDay()) { selCell = null; el.hidden = true; return; }
  let h = `<div class="row"><h3>${WD[d.getDay()]} ${md(d)} ${t}–${hm(hh * 60 + mm + SLOT)}</h3><button type="button" class="x" id="detail-x" aria-label="關閉">×</button></div>`;
  for (const p of everyone()) {
    const c = rec.cache(p, d, i);
    const mine = p.id === "me" ? rawCell(S.me, d, i) : null;
    const extra = mine && mine.title ? mine.title + (mine.st !== c.st && c.st ? "（別人看到：不行）" : "") : "";
    h += `<div class="row"><span>${esc(p.name || "你")} <span class="muted small">${p.role === "req" ? "必到" : "選擇性"}</span></span><span><span class="muted small">${esc(extra)}</span> <span class="chip ${ST_CLS[c.st]}"><span class="dot"></span>${ST_NAME[c.st]}</span></span></div>`;
  }
  el.innerHTML = h; el.hidden = false;
  $("detail-x").onclick = () => { selCell = null; renderAll(); };
}
function renderRecs(rec) {
  const ol = $("recs");
  $("rec-sub").textContent = rec.feasible ? `${rec.perfectDays} 天有全員可以的時段` : "";
  if (!rec.chosen.length) { ol._html = null; ol.innerHTML = `<li class="note">這段期間沒有可排的時段（可能日期已經過了）。${isAdmin() ? "到上面的揪團設定放寬每天的時間、拉長週數，或縮短時長。" : "請發起人調整日期範圍。"}</li>`; $("final").hidden = true; return; }
  setHTML(ol, (rec.feasible ? "" : `<li class="note"><strong>沒有必到的人都能來的時段。</strong>下面是最接近的。要排得出來得放寬條件：改必到名單、時長或日期範圍。</li>`) + rec.chosen.map((c, ix) => {
    const ex = explain(c); const on = picked && ymd(picked.d) === ymd(c.d) && picked.i === c.i;
    return `<li><button type="button" class="rec" data-ix="${ix}" aria-pressed="${!!on}"><span class="rk">${ix + 1}</span><span class="when">${fmtCand(c)}</span><span class="tier t${ex.tier}">${ex.label}</span><span class="why">${esc(ex.text)}</span></button></li>`;
  }).join(""));
  ol.querySelectorAll(".rec").forEach(b => b.onclick = () => {
    const c = rec.chosen[+b.dataset.ix];
    const same = picked && ymd(picked.d) === ymd(c.d) && picked.i === c.i;
    picked = same ? null : { d: c.d, i: c.i, k: c.k };
    if (picked) { weekIdx = Math.floor(allDays().findIndex(x => ymd(x) === ymd(c.d)) / 7); view = "group"; }
    renderAll();
  });
  const el = $("final");
  if (!picked) { el.hidden = true; return; }
  const when = fmtCand(picked);
  const top3 = rec.chosen.slice(0, 3).map((c, ix) => `${ix + 1}. ${fmtCand(c)}（${explain(c).label}）`).join("\n");
  el.innerHTML = `<div class="note"><strong>選中：</strong>${when}。推薦不是定案，有「待確認」的人要先問過他能不能調整。</div>
    <div class="links">
      ${isAdmin() ? `<button type="button" class="btn primary" id="do-final">定案這個時段</button>` : ""}
      <button type="button" class="btn" id="copy-vote">複製前三名讓大家投票</button>
    </div>
    <textarea id="final-fallback" readonly hidden></textarea>`;
  el.hidden = false;
  $("copy-vote").onclick = () => copyText(`【${S.poll.title}】候選時間，回個數字投票：\n${top3}`, $("final-fallback"));
  if (isAdmin()) $("do-final").onclick = () => {
    const f = { d: ymd(picked.d), m: S.poll.ds * 60 + picked.i * SLOT, dur: S.poll.dur };
    picked = null;
    if (MODE === "demo") { demoFinal = f; renderAll(); } else changeCfg(c => { c.final = f; });
    toast("已定案，大家打開連結就會看到");
    $("decided").scrollIntoView({ block: "nearest" });
  };
}
function renderDecided() {
  const el = $("decided"); const f = getFinal();
  if (!f) { el.hidden = true; return; }
  const d = parseYmd(f.d);
  const tz = MODE === "poll" && R.cfg.tz && R.cfg.tz !== MY_TZ ? R.cfg.tz : "";        // 時區不同的人：照揪團的時區換算成正確的時刻
  const s = L.wallToMs(d.getFullYear(), d.getMonth(), d.getDate(), Math.floor(f.m / 60), f.m % 60, 0, tz), e = s + f.dur * 60000;
  const when = fmtSlot(d, f.m, f.dur) + (tz ? `（${tz} 時間）` : "");
  const z = ms => new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const gcal = `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${encodeURIComponent(S.poll.title)}&dates=${z(s)}/${z(e)}`;
  el.innerHTML = `<div class="bar"><h2>已定案</h2>${isAdmin() ? `<button type="button" class="btn ghost" id="un-final">取消定案</button>` : ""}</div>
    <p class="when">${esc(when)}</p>
    <div class="links">
      <a class="btn primary" href="${gcal}" target="_blank" rel="noopener">加到 Google 日曆</a>
      <button type="button" class="btn" id="dl-ics">加到 Apple／其他行事曆</button>
      <button type="button" class="btn" id="copy-final">複製通知文字</button>
    </div>
    <textarea id="decided-fallback" readonly hidden></textarea>`;
  el.hidden = false;
  $("copy-final").onclick = () => copyText(`【${S.poll.title}】時間定了：${when}`, $("decided-fallback"));
  $("dl-ics").onclick = () => {
    const ics = L.makeIcs(S.poll.title, s, e, `gc-${f.d}-${f.m}@jiutuan`);
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([ics], { type: "text/calendar" })); a.download = "揪團.ics";
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };
  if (isAdmin()) $("un-final").onclick = () => { if (MODE === "demo") { demoFinal = null; renderAll(); } else changeCfg(c => { c.final = null; }); };
}
function mySendState() {
  if (MODE !== "poll") return { state: "demo" };
  const sent = R.local.sent;
  if (!sent) return { state: "none" };
  const changed = sent.sig !== payloadSig(buildPayload());
  const stored = R.pool ? R.pool.seenCount(sent.id) : 0;
  return { state: changed ? "changed" : "sent", at: sent.at, stored };
}
function renderPeople() {
  const ppl = everyone(); const ss = mySendState(); const admin = isAdmin();
  const responded = S.people.length + (ss.state === "sent" || ss.state === "changed" ? 1 : 0);
  $("ppl-sub").textContent = MODE === "demo" ? `${ppl.length} 人` : `${responded} 人已回覆`;
  setHTML($("people"), ppl.map(p => {
    const me = p.id === "me";
    const meta = me ? (MODE === "demo" ? "你" : ss.state === "none" ? "你 · 還沒送出，別人看不到" : ss.state === "changed" ? "你 · 改過但還沒送出" : "你 · 已送出")
      : `${ago(p.at)}更新 · ${(LEVELS[p.privacy - 1] || LEVELS[0]).name}`;
    const role = admin
      ? `<select aria-label="${esc(p.name || "你")} 的角色" data-role="${esc(p.id)}"><option value="req"${p.role === "req" ? " selected" : ""}>必到</option><option value="opt"${p.role !== "req" ? " selected" : ""}>選擇性</option></select>`
      : `<span class="chip">${p.role === "req" ? "必到" : "選擇性"}</span>`;
    return `<div class="person"><div style="min-width:0"><div class="nm">${esc(p.name || "（還沒填名字）")}</div><div class="meta">${esc(meta)}</div></div>${role}
      ${admin && !me ? `<button type="button" class="x" data-rm="${esc(p.id)}" aria-label="把 ${esc(p.name)} 從結果裡拿掉">×</button>` : "<span></span>"}</div>`;
  }).join(""));
  $("people").querySelectorAll("[data-role]").forEach(s => s.onchange = () => {
    const id = s.dataset.role, opt = s.value === "opt";
    if (MODE === "demo") { everyone().find(x => x.id === id).role = s.value; renderAll(); return; }
    const pk = id === "me" ? R.pk : id;
    changeCfg(c => { if (opt) c.roles[pk] = "opt"; else delete c.roles[pk]; });
  });
  $("people").querySelectorAll("[data-rm]").forEach(b => b.onclick = () => {
    const id = b.dataset.rm;
    if (MODE === "demo") { S.people = S.people.filter(p => p.id !== id); renderAll(); return; }
    changeCfg(c => { if (!c.hidden.includes(id)) c.hidden.push(id); });
    toast("已從結果裡拿掉");
  });
  const hint = $("ppl-hint"); const hiddenN = MODE === "poll" ? R.cfg.hidden.length : 0;
  const bits = [];
  if (MODE === "poll" && !S.people.length) bits.push("還沒有其他人回覆。把邀請連結貼到群組吧。");
  if (admin && MODE === "poll") bits.push("「必到」的人不行的時段不會被推薦；「選擇性」的人來不了只會往後排。");
  hint.innerHTML = bits.map(esc).join("<br>") + (admin && hiddenN ? `${bits.length ? "<br>" : ""}已拿掉 ${hiddenN} 人。<a href="#" id="unhide">全部放回來</a>` : "");
  hint.hidden = !hint.innerHTML;
  if ($("unhide")) $("unhide").onclick = e => { e.preventDefault(); changeCfg(c => { c.hidden = []; }); };
}
/* 同一個行事曆裡同名的行程歸成一類 */
function groupItems(items) {
  const m = new Map();
  for (const it of items) { const k = (it.cal || "") + "\u0000" + it.title; let g = m.get(k); if (!g) { g = { k, title: it.title, cal: it.cal, items: [] }; m.set(k, g); } g.items.push(it); }
  for (const g of m.values()) g.items.sort((a, b) => a.s - b.s);
  return [...m.values()].sort((a, b) => a.items[0].s - b.items[0].s);
}
function describeGroup(g) {
  const f = new Date(g.items[0].s), n = g.items.length;
  const t = g.items[0].allDay ? "全天" : hm(f.getHours() * 60 + f.getMinutes());
  if (n === 1) return `${WD[f.getDay()]} ${md(f)} ${t}`;
  const wds = [...new Set(g.items.map(x => new Date(x.s).getDay()))].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
  return `${n} 次 · 週${wds.map(w => WD[w]).join("、")} · ${md(f)} 起${g.items[0].allDay ? " · 全天" : ""}`;
}
function renderGroups(box, items, onChange, emptyText) {
  const groups = groupItems(items);
  if (!groups.length) { setHTML(box, `<p class="small muted">${emptyText}</p>`); return; }
  setHTML(box, groups.map((g, ix) => {
    const lvls = new Set(g.items.map(x => x.level)); const one = lvls.size === 1 ? [...lvls][0] : null;
    const opt = (v, l) => `<option value="${v}"${one === v ? " selected" : ""}>${l}</option>`;
    return `<div class="grp${one === 0 ? " off" : ""}"><div style="min-width:0"><div class="ti">${esc(g.title)}</div><div class="tm">${esc(describeGroup(g))}${g.cal ? " · " + esc(g.cal) : ""}</div></div>
      <select data-g="${ix}" aria-label="${esc(g.title)} 算不算忙">${one === null ? '<option value="" selected disabled>各次不同</option>' : ""}${opt(2, "不行")}${opt(1, "可以喬")}${opt(0, "不算")}</select></div>`;
  }).join(""));
  box.querySelectorAll("select").forEach(sel => sel.onchange = () => { for (const it of groups[+sel.dataset.g].items) it.level = +sel.value; onChange(); });
}
function renderMe() {
  if (MODE === "home" || !S || !S.poll) return;
  if (document.activeElement !== $("me-name")) $("me-name").value = S.me.name;
  $("g-connect").hidden = !CFG.GOOGLE_CLIENT_ID;
  $("ics-demo").hidden = MODE !== "demo";
  $("a-get").hidden = !CFG.SHORTCUT_URL; if (CFG.SHORTCUT_URL) $("a-get").href = CFG.SHORTCUT_URL;
  $("a-run").href = "shortcuts://run-shortcut?name=" + encodeURIComponent(CFG.SHORTCUT_NAME);
  $("a-name").textContent = CFG.SHORTCUT_NAME;
  const hasFlex = S.me.events.some(e => e.level === 1) || Object.values(S.me.paint).includes(1);
  setHTML($("levels"), LEVELS.map(l => `<label><input type="radio" name="lv" value="${l.lv}"${S.me.privacy === l.lv ? " checked" : ""}><strong>${l.name}</strong><span class="see">${l.see}</span></label>`).join("")
    + (hasFlex && S.me.privacy === 1 ? `<p class="note">你有標「可以喬」的時段，但照現在的設定別人會看到「不行」。想讓它算進推薦，選「也分享可以喬的時段」。</p>` : ""));
  $("levels").querySelectorAll("input").forEach(r => r.onchange = () => { S.me.privacy = +r.value; commit(); });
  const { from, to } = pollWindow();
  const inRange = S.me.events.filter(e => e.e > from && e.s < to);
  $("ev-count").textContent = inRange.length ? ` ${groupItems(inRange).length} 類 · ${inRange.length} 次` : "";
  renderGroups($("evlist"), inRange, () => commit(), "還沒有加入任何行程。");
  // 送出狀態
  const ss = mySendState(); const btn = $("send-btn"); const note = $("send-note");
  $("sendbox").hidden = false; $("withdraw-btn").hidden = !(ss.state === "sent" || ss.state === "changed");
  if (ss.state === "demo") { btn.hidden = true; note.textContent = "示範模式不會送出任何東西。"; $("me-state").textContent = ""; return; }
  btn.hidden = false;
  if (ss.state === "none") { btn.disabled = false; btn.textContent = "送出我的時間"; note.textContent = "送出後，有這個連結的人會看到你哪些時段可以。行程有變，改完再送一次就好。"; $("me-state").textContent = "還沒送出"; }
  else if (ss.state === "changed") { btn.disabled = false; btn.textContent = "送出更新"; note.textContent = "你改過時間、名字或分享設定，但別人看到的還是上一次送出的版本。"; $("me-state").textContent = "有變更還沒送出"; }
  else { btn.disabled = true; btn.textContent = "已送出"; note.textContent = ss.stored ? `${ago(ss.at)}送出，${ss.stored} 個站台已存。之後有變動，改完會出現「送出更新」。` : `${ago(ss.at)}送出，但還沒同步出去。連上線後會自動補送，這個分頁先不要關。`; $("me-state").textContent = ss.stored ? "已送出" : "等待同步"; }
}
function renderAll() {
  if (MODE === "home") return;
  if (painting) { renderQueued = true; return; }
  const ready = MODE === "demo" || !!(R && R.cfg && S.poll);
  $("loading").hidden = ready; $("poll-body").hidden = !ready;
  renderHeader(); renderNotices();
  if (!ready) { renderLoading(); return; }
  renderSettings();
  const rec = recommend();
  if (picked && !rec.chosen.some(c => ymd(c.d) === ymd(picked.d) && c.i === picked.i)) picked = null;
  $("steps").hidden = MODE === "poll" && !!R.local.sent;
  renderDecided(); renderCal(rec); renderDetail(rec); renderRecs(rec); renderPeople(); renderMe();
}
function commit() { saveLocal(); renderAll(); }

/* ========= 匯入：所有來源都先進「加入前先確認」 ========= */
function openReview(label, instances, warnings, calsOff) {
  const { from, to } = pollWindow();
  const seen = new Set(S.me.events.map(e => `${e.title}|${e.s}|${e.e}`));
  let dup = 0; const items = [];
  for (const x of instances) {
    if (!(x.s < to && x.e > from)) continue;
    const k = `${x.title}|${x.s}|${x.e}`; if (seen.has(k)) { dup++; continue; } seen.add(k);
    items.push({ id: uid(), s: x.s, e: x.e, title: x.title || "（無標題）", allDay: !!x.allDay, recurring: !!x.recurring, cal: x.cal || "", level: (x.allDay || x.transparent) ? 0 : 2 });
  }
  warnings = (warnings || []).slice();
  if (dup) warnings.push(`${dup} 次已經加入過，這次略過`);
  stage = { label, items, warnings, off: new Set(calsOff || []) };
  renderReview();
  $("review").hidden = false; $("review").scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
}
function renderReview() {
  if (!stage) return;
  const cals = [...new Set(stage.items.map(x => x.cal))];
  $("rv-src").textContent = stage.label;
  $("rv-cals-wrap").hidden = cals.length < 2;
  $("rv-cals").innerHTML = cals.map((c, ix) => `<label><input type="checkbox" data-cal="${ix}"${stage.off.has(c) ? "" : " checked"}> ${esc(c || "（未命名行事曆）")} <span class="muted small">${stage.items.filter(x => x.cal === c).length}</span></label>`).join("");
  $("rv-cals").querySelectorAll("input").forEach(cb => cb.onchange = () => { const c = cals[+cb.dataset.cal]; cb.checked ? stage.off.delete(c) : stage.off.add(c); renderReview(); });
  const vis = stage.items.filter(x => !stage.off.has(x.cal));
  renderGroups($("rv-list"), vis, renderReview, "這段期間沒有行程，或選的行事曆都關掉了。");
  const cnt = [0, 0, 0]; for (const x of vis) cnt[x.level]++;
  $("rv-sum").textContent = `會加入：${cnt[2]} 次不行、${cnt[1]} 次可以喬；${cnt[0]} 次不算`;
  $("rv-warn").hidden = !stage.warnings.length; $("rv-warn").textContent = "注意：" + stage.warnings.join("；");
}
function closeReview() { stage = null; $("review").hidden = true; }
function importIcsText(text, label) {
  const vevents = L.parseIcs(text);
  if (!vevents.length) { $("ics-status").textContent = `${label}：找不到任何行程，確認是 .ics 檔嗎？`; return; }
  const { from, to } = pollWindow();
  L.tzWarn.clear();
  const { instances, warnings } = L.expandEvents(vevents, from - 7 * 86400000, to + 7 * 86400000);
  if (L.tzWarn.size) warnings.push(`看不懂時區 ${[...L.tzWarn].join("、")}，先當成你這台裝置的時區`);
  openReview(`${label} · ${vevents.length} 個行程`, instances.map(x => ({ ...x, cal: label })), warnings);
}
function importShortcutText(text) {
  const { out, bad } = L.parseShortcut(text);
  if (!out.length) { toast("看不懂貼上的內容，請確認是捷徑複製出來的"); return false; }
  openReview(`iPhone 行事曆 · ${out.length} 次`, out, bad.length ? [`第 ${bad.slice(0, 5).join("、")}${bad.length > 5 ? " 等" : ""} 行看不懂，已略過`] : []);
  return true;
}

/* ========= Google 日曆：瀏覽器端一次性授權，讀完就撤銷 ========= */
const G_SCOPES = "https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.events.readonly";
function loadScript(src) { return new Promise((ok, no) => { const el = document.createElement("script"); el.src = src; el.onload = ok; el.onerror = () => no(new Error("load")); document.head.appendChild(el); setTimeout(() => no(new Error("timeout")), 8000); }); }
async function gget(token, url) {
  const r = await fetch(url, { headers: { Authorization: "Bearer " + token } });
  if (!r.ok) throw new Error(`Google 回應 ${r.status}`);
  return r.json();
}
async function connectGoogle() {
  const st = $("ics-status");
  if (!CFG.GOOGLE_CLIENT_ID) return;
  if (IN_APP) { st.textContent = "Google 不允許在 LINE 這類內建瀏覽器裡登入。請先用 Safari 或 Chrome 開啟這個頁面。"; return; }
  st.textContent = "正在開啟 Google 授權…";
  try { if (!window.google?.accounts?.oauth2) await loadScript("https://accounts.google.com/gsi/client"); }
  catch (e) { st.textContent = "連不到 Google 的授權服務，請確認網路後再試。"; return; }
  const client = google.accounts.oauth2.initTokenClient({
    client_id: CFG.GOOGLE_CLIENT_ID, scope: G_SCOPES,
    error_callback: () => { st.textContent = "授權視窗被關掉或被瀏覽器擋住了，什麼都沒讀。"; },
    callback: async resp => {
      if (resp.error) { st.textContent = "沒有完成授權，什麼都沒讀。"; return; }
      const token = resp.access_token;
      try {
        st.textContent = "正在讀你的行事曆清單…";
        const cals = []; let lp = "";
        do {
          const r = await gget(token, "https://www.googleapis.com/calendar/v3/users/me/calendarList?minAccessRole=reader&maxResults=250&fields=nextPageToken,items(id,summary,summaryOverride,primary,selected,accessRole)" + (lp ? "&pageToken=" + encodeURIComponent(lp) : ""));
          cals.push(...(r.items || [])); lp = r.nextPageToken || "";
        } while (lp);
        const { from, to } = pollWindow(); const out = []; const off = [];
        for (const cal of cals) {
          const name = cal.summaryOverride || cal.summary || cal.id;
          if (!cal.primary && !(cal.selected && (cal.accessRole === "owner" || cal.accessRole === "writer"))) off.push(name);   // 節日、別人的行事曆預設不算
          let page = "";
          do {
            const q = new URLSearchParams({ singleEvents: "true", orderBy: "startTime", timeMin: new Date(from).toISOString(), timeMax: new Date(to).toISOString(), maxResults: "2500", fields: "nextPageToken,items(status,summary,start,end,transparency,recurringEventId,eventType,attendees(self,responseStatus))" });
            if (page) q.set("pageToken", page);
            st.textContent = `正在讀「${name}」…`;
            const r = await gget(token, `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(cal.id)}/events?${q}`);
            for (const ev of r.items || []) { const m = L.mapGoogleEvent(ev, name); if (m) out.push(m); }
            page = r.nextPageToken || "";
          } while (page);
        }
        st.textContent = `讀完了，共 ${out.length} 次行程。授權已撤銷。`;
        openReview(`Google 日曆 · ${cals.length} 個行事曆`, out, [], off);
      } catch (err) { st.textContent = "讀取失敗：" + err.message; }
      finally { try { google.accounts.oauth2.revoke(token, () => { }); } catch (e) { } }
    }
  });
  client.requestAccessToken();
}

/* ========= 事件綁定（揪團頁與示範共用） ========= */
function paintAt(td) {
  if (!td || !td.dataset.k) return;
  const k = td.dataset.k;
  if (brush === -1) delete S.me.paint[k]; else S.me.paint[k] = brush;
  paintedAny = true;
  td.style.backgroundColor = MECOL[rawCell(S.me, parseYmd(td.dataset.d), +td.dataset.i).st];
}
function wirePoll() {
  $("go-home").onclick = e => { e.preventDefault(); location.hash = ""; };
  $("loading-retry").onclick = () => location.reload();
  $("settings").addEventListener("submit", e => e.preventDefault());
  $("settings").addEventListener("change", () => {
    if (!isAdmin()) return;
    let ds = +$("s-ds").value, de = +$("s-de").value; if (de <= ds) de = Math.min(24, ds + 1);
    const patch = { title: $("s-title").value.trim() || "揪團", start: $("s-start").value || S.poll.start, weeks: +$("s-weeks").value, dur: +$("s-dur").value, wd: $("s-wd").value, ds, de };
    picked = null; selCell = null;
    changeCfg(c => Object.assign(c, patch));
  });
  $("admin-link").onclick = () => copyText(location.origin + location.pathname + "#g=" + R.code + "&a=" + G.b64u(R.sk), $("admin-fallback"), "管理連結已複製。它能改設定和定案，只留給自己。");
  $("me-name").addEventListener("input", () => { S.me.name = $("me-name").value.slice(0, 20); });
  $("me-name").addEventListener("change", () => { S.me.name = $("me-name").value.trim().slice(0, 20); commit(); });
  $("v-group").onclick = () => { view = "group"; renderAll(); };
  $("v-me").onclick = () => { view = "me"; selCell = null; renderAll(); };
  $("v-pv").onclick = () => { view = "pv"; selCell = null; renderAll(); };
  $("w-prev").onclick = () => { weekIdx = Math.max(0, weekIdx - 1); renderAll(); };
  $("w-next").onclick = () => { weekIdx = Math.min(S.poll.weeks - 1, weekIdx + 1); renderAll(); };
  document.querySelectorAll("[data-brush]").forEach(b => b.onclick = () => { brush = +b.dataset.brush; document.querySelectorAll("[data-brush]").forEach(x => x.setAttribute("aria-pressed", x === b)); });

  /* 塗色：滑鼠與觸控都支援 */
  const cal = $("cal");
  cal.addEventListener("pointerdown", e => {
    const td = e.target.closest("td.c"); if (!td) return;
    if (view === "group") { selCell = selCell === td.dataset.k ? null : td.dataset.k; renderAll(); return; }
    if (view !== "me") return;
    painting = true; paintedAny = false; e.preventDefault(); paintAt(td);
  });
  cal.addEventListener("pointermove", e => { if (!painting) return; const el = document.elementFromPoint(e.clientX, e.clientY); paintAt(el && el.closest("td.c")); });
  const endPaint = () => { if (!painting) return; painting = false; if (paintedAny || renderQueued) { renderQueued = false; commit(); } };
  window.addEventListener("pointerup", endPaint);
  window.addEventListener("pointercancel", endPaint);

  $("ics-file").addEventListener("change", async e => { for (const f of e.target.files) importIcsText(await f.text(), f.name); e.target.value = ""; });
  $("ics-demo").onclick = () => importIcsText(L.demoIcs(S.poll.start), "示範行事曆");
  $("g-connect").onclick = connectGoogle;
  $("paint-go").onclick = () => { view = "me"; selCell = null; renderAll(); $("cal-panel").scrollIntoView({ block: "start" }); };
  $("a-open").onclick = () => { $("apple-wrap").open = true; $("apple-wrap").scrollIntoView({ block: "nearest" }); };
  $("a-pastebtn").onclick = async () => {
    let text = "";
    try { text = await navigator.clipboard.readText(); } catch (e) { }
    if (text && importShortcutText(text)) return;
    $("a-paste").focus(); if (!text) toast("請長按下面的框框手動貼上，再按「讀取貼上的內容」");
  };
  $("a-read").onclick = () => { if (importShortcutText($("a-paste").value)) $("a-paste").value = ""; };
  if (IS_IOS) $("apple-wrap").open = true;
  document.querySelectorAll("[data-all]").forEach(b => b.onclick = () => { if (!stage) return; for (const x of stage.items) if (!stage.off.has(x.cal)) x.level = +b.dataset.all; renderReview(); });
  $("rv-cancel").onclick = () => { closeReview(); toast("沒有加入任何行程"); };
  $("rv-apply").onclick = () => {
    if (!stage) return;
    const add = stage.items.filter(x => !stage.off.has(x.cal));
    S.me.events = S.me.events.concat(add);
    $("ics-status").textContent = `已加入 ${add.length} 次行程（${stage.label}）。${MODE === "poll" ? "確認後記得按「送出」。" : ""}`;
    closeReview(); view = "me"; commit(); toast("已加入");
  };
  $("ics-clear").onclick = () => { S.me.events = []; S.me.paint = {}; $("ics-status").textContent = "已清空你匯入和塗過的時間。"; commit(); };
  $("send-btn").onclick = () => sendResponse(false);
  $("withdraw-btn").onclick = () => sendResponse(true);
}

/* ========= 啟動 ========= */
window.addEventListener("hashchange", () => location.reload());
(function boot() {
  const h = location.hash.replace(/^#/, "");
  if (h === "demo") return bootDemo();
  const q = new URLSearchParams(h);
  if (q.get("g")) return bootPoll(q.get("g"), q.get("a"));
  bootHome();
})();
