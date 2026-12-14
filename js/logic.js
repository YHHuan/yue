/* 揪團排時間：不碰畫面的純邏輯（時間工具、時區、.ics 解析、Google／捷徑格式轉換）。瀏覽器與 Node 都能載入。 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.GCLogic = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";
  const WD = ["日", "一", "二", "三", "四", "五", "六"];
  const pad = n => String(n).padStart(2, "0");
  const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parseYmd = s => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
  const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
  const hm = min => `${pad(Math.floor(min / 60))}:${pad(min % 60)}`;
  const md = d => `${d.getMonth() + 1}/${d.getDate()}`;
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const uid = () => Math.random().toString(36).slice(2, 9);

  /* ========= 時區：把某時區的牆上時間轉成 UTC 毫秒 ========= */
  const tzFmtCache = {}; const tzWarn = new Set();
  function tzOffsetMs(utcMs, tz) {
    let f = tzFmtCache[tz];
    if (!f) f = tzFmtCache[tz] = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    const p = {}; for (const x of f.formatToParts(new Date(utcMs))) p[x.type] = x.value;
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second) - utcMs;
  }
  const WIN_TZ = { "Taipei Standard Time": "Asia/Taipei", "China Standard Time": "Asia/Shanghai", "Tokyo Standard Time": "Asia/Tokyo", "Pacific Standard Time": "America/Los_Angeles", "Eastern Standard Time": "America/New_York", "GMT Standard Time": "Europe/London", "Central Europe Standard Time": "Europe/Budapest", "W. Europe Standard Time": "Europe/Berlin" };
  function wallToMs(y, mo, d, h, mi, s, tz) {
    if (!tz) return new Date(y, mo, d, h, mi, s).getTime();               // floating：當作本機時間
    if (tz === "UTC" || tz === "Z") return Date.UTC(y, mo, d, h, mi, s);
    tz = WIN_TZ[tz] || tz.replace(/^\/[^/]+\/[^/]+\//, "");               // Windows 名稱與 /mozilla.org/... 前綴
    try {
      const guess = Date.UTC(y, mo, d, h, mi, s);
      let t = guess - tzOffsetMs(guess, tz);
      t = guess - tzOffsetMs(t, tz);
      return t;
    } catch (e) { tzWarn.add(tz); return new Date(y, mo, d, h, mi, s).getTime(); }
  }

  /* ========= ICS 解析 ========= */
  function parseIcsDate(val, params) {
    const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(val.trim());
    if (!m) return null;
    const [, y, mo, d, h, mi, s, z] = m;
    const allDay = params.VALUE === "DATE" || h === undefined;
    const wall = { y: +y, mo: +mo - 1, d: +d, h: +(h || 0), mi: +(mi || 0), s: +(s || 0) };
    const tz = z ? "UTC" : (allDay ? null : (params.TZID || null));
    return { wall, tz, allDay, ms: wallToMs(wall.y, wall.mo, wall.d, wall.h, wall.mi, wall.s, tz) };
  }
  function parseDuration(v) {
    const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(v.trim());
    if (!m) return 0;
    return ((+(m[2] || 0)) * 7 * 86400 + (+(m[3] || 0)) * 86400 + (+(m[4] || 0)) * 3600 + (+(m[5] || 0)) * 60 + (+(m[6] || 0))) * 1000;
  }
  const unescapeText = s => s.replace(/\\n/gi, " ").replace(/\\([,;\\])/g, "$1");
  function parseIcs(text) {
    const lines = text.replace(/\r\n?/g, "\n").replace(/\n[ \t]/g, "").split("\n");
    const events = []; let cur = null; let depth = 0;
    for (const raw of lines) {
      if (!raw) continue;
      if (raw === "BEGIN:VEVENT") { cur = { params: {}, exdates: [], rdates: [] }; depth = 0; continue; }
      if (raw === "END:VEVENT") { if (cur) events.push(cur); cur = null; continue; }
      if (!cur) continue;
      if (raw.startsWith("BEGIN:")) { depth++; continue; }      // VALARM 等子元件
      if (raw.startsWith("END:")) { depth--; continue; }
      if (depth > 0) continue;
      const ci = raw.indexOf(":"); if (ci < 0) continue;
      const head = raw.slice(0, ci), value = raw.slice(ci + 1);
      const [name, ...ps] = head.split(";");
      const params = {}; for (const p of ps) { const [k, v] = p.split("="); params[k.toUpperCase()] = (v || "").replace(/^"|"$/g, ""); }
      const N = name.toUpperCase();
      if (N === "DTSTART") cur.start = parseIcsDate(value, params);
      else if (N === "DTEND") cur.end = parseIcsDate(value, params);
      else if (N === "DURATION") cur.duration = parseDuration(value);
      else if (N === "SUMMARY") cur.summary = unescapeText(value);
      else if (N === "RRULE") cur.rrule = Object.fromEntries(value.split(";").map(x => x.split("=")));
      else if (N === "EXDATE") for (const v of value.split(",")) { const d = parseIcsDate(v, params); if (d) cur.exdates.push(d.ms); }
      else if (N === "RDATE" && params.VALUE !== "PERIOD") for (const v of value.split(",")) { const d = parseIcsDate(v, params); if (d) cur.rdates.push(d.ms); }
      else if (N === "RECURRENCE-ID") cur.recurId = parseIcsDate(value, params);
      else if (N === "UID") cur.uid = value;
      else if (N === "TRANSP") cur.transp = value.trim().toUpperCase();
      else if (N === "STATUS") cur.status = value.trim().toUpperCase();
    }
    return events;
  }
  const BYDAY_IDX = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };
  /* 把 VEVENT 展開成落在 [winStart, winEnd) 的實例 */
  function expandEvents(vevents, winStart, winEnd) {
    const out = []; const warn = new Set();
    const overridden = {};   // RECURRENCE-ID 覆寫：把被覆寫的那一次從母行程剔除
    for (const e of vevents) if (e.recurId && e.uid) (overridden[e.uid] ||= []).push(e.recurId.ms);
    for (const e of vevents) {
      if (!e.start || e.status === "CANCELLED") continue;
      const dur = e.end ? (e.end.ms - e.start.ms) : (e.duration || (e.start.allDay ? 86400000 : 3600000));
      const base = { title: e.summary || "（無標題）", allDay: e.start.allDay, transparent: e.transp === "TRANSPARENT", recurring: !!e.rrule };
      const push = ms => { if (ms < winEnd && ms + dur > winStart) out.push({ ...base, s: ms, e: ms + dur }); };
      for (const ms of e.rdates) push(ms);
      if (!e.rrule) { push(e.start.ms); continue; }
      const r = e.rrule; const freq = (r.FREQ || "").toUpperCase();
      const interval = Math.max(1, +(r.INTERVAL || 1));
      const untilD = r.UNTIL ? parseIcsDate(r.UNTIL, {}) : null;
      const until = !untilD ? Infinity : untilD.allDay ? untilD.ms + 86400000 - 1 : untilD.ms;
      const count = r.COUNT ? +r.COUNT : Infinity;
      const ex = new Set([...e.exdates, ...(overridden[e.uid] || [])]);
      const w = e.start.wall; const tz = e.start.tz;
      const startDay = new Date(w.y, w.mo, w.d);
      let byday = null;
      if (r.BYDAY) {
        const parts = r.BYDAY.split(",");
        if (parts.some(p => /^[+-]?\d/.test(p))) { warn.add(`「${base.title}」是「每月第幾個星期幾」的重複，只算第一次`); push(e.start.ms); continue; }
        byday = new Set(parts.map(p => BYDAY_IDX[p]));
      }
      if (!["DAILY", "WEEKLY", "MONTHLY", "YEARLY"].includes(freq)) { warn.add(`「${base.title}」的重複規則 ${freq} 不支援，只算第一次`); push(e.start.ms); continue; }
      if (freq === "YEARLY" && (r.BYDAY || r.BYMONTH || r.BYMONTHDAY || r.BYYEARDAY || r.BYWEEKNO)) { warn.add(`「${base.title}」的每年規則太複雜，只算第一次`); push(e.start.ms); continue; }
      if (r.BYSETPOS || r.BYHOUR || r.BYMINUTE) { warn.add(`「${base.title}」有不支援的重複條件，只算第一次`); push(e.start.ms); continue; }
      const bymd = r.BYMONTHDAY ? new Set(r.BYMONTHDAY.split(",").map(Number)) : null;
      if (bymd && [...bymd].some(x => x < 0)) { warn.add(`「${base.title}」用了倒數第幾天，只算第一次`); push(e.start.ms); continue; }
      const wkst = BYDAY_IDX[(r.WKST || "MO").toUpperCase()] ?? 1;
      const weekStartOf = d => addDays(d, -((d.getDay() - wkst + 7) % 7));
      const startWeek = weekStartOf(startDay);
      let n = 0;
      // 沒有 COUNT 時直接從視窗附近開始算；有 COUNT 才需要從頭數
      const i0 = count === Infinity ? Math.max(0, Math.floor((winStart - startDay.getTime()) / 86400000) - 2) : 0;
      const iMax = count === Infinity ? i0 + 366 * 5 : 366 * 60;
      for (let i = i0; i < iMax; i++) {
        const day = addDays(startDay, i);
        let ok = false;
        if (freq === "DAILY") ok = i % interval === 0 && (!byday || byday.has(day.getDay()));
        else if (freq === "WEEKLY") {
          const wk = Math.round((weekStartOf(day) - startWeek) / (7 * 86400000));
          ok = wk % interval === 0 && (byday ? byday.has(day.getDay()) : day.getDay() === startDay.getDay());
        } else if (freq === "MONTHLY") {
          const months = (day.getFullYear() - w.y) * 12 + day.getMonth() - w.mo;
          ok = months % interval === 0 && (bymd ? bymd.has(day.getDate()) : byday ? byday.has(day.getDay()) : day.getDate() === w.d);
        } else if (freq === "YEARLY") {
          ok = day.getDate() === w.d && day.getMonth() === w.mo && (day.getFullYear() - w.y) % interval === 0;
        }
        if (!ok || day < startDay) continue;
        const ms = e.start.allDay ? day.getTime() : wallToMs(day.getFullYear(), day.getMonth(), day.getDate(), w.h, w.mi, w.s, tz);
        if (ms > until) break;
        n++; if (n > count) break;
        if (!ex.has(ms)) push(ms);
        if (ms >= winEnd) break;
      }
    }
    return { instances: out, warnings: [...warn] };
  }

  /* ========= Google events.list（singleEvents=true）的項目 → 我們的格式 ========= */
  function mapGoogleEvent(ev, calName) {
    if (!ev || ev.status === "cancelled") return null;
    if ((ev.attendees || []).some(a => a.self && a.responseStatus === "declined")) return null;
    if (!ev.start || !ev.end) return null;
    const allDay = !!ev.start.date;
    const toMs = x => x.dateTime ? Date.parse(x.dateTime) : parseYmd(x.date).getTime();
    return {
      s: toMs(ev.start), e: toMs(ev.end), title: ev.summary || "（無標題）", allDay,
      transparent: ev.transparency === "transparent" || ev.eventType === "workingLocation",
      recurring: !!ev.recurringEventId, cal: calName
    };
  }

  /* ========= iPhone 捷徑輸出 ========= */
  /* 日期盡量寬鬆：ISO 8601、yyyy-MM-dd HH:mm、2026/12/14 下午2:00、2026年12月14日 下午2:00、Dec 14, 2026 at 2:00 PM */
  function parseLooseDate(v) {
    v = String(v || "").trim().replace(/ | /g, " ");
    if (!v) return NaN;
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v)) { const t = Date.parse(v); if (!isNaN(t)) return t; }
    const m = /^(\d{4})\s*[-\/.年]\s*(\d{1,2})\s*[-\/.月]\s*(\d{1,2})\s*日?(?:[\sT,]*(上午|下午|AM|PM)?\s*(\d{1,2})[:：](\d{2})(?::\d{2})?\s*(上午|下午|AM|PM)?)?/i.exec(v);
    if (m) {
      let h = +(m[5] || 0); const ap = (m[4] || m[7] || "").toLowerCase();
      if ((ap === "下午" || ap === "pm") && h < 12) h += 12;
      if ((ap === "上午" || ap === "am") && h === 12) h = 0;
      return new Date(+m[1], +m[2] - 1, +m[3], h, +(m[6] || 0)).getTime();
    }
    const t = Date.parse(v.replace(/\s+at\s+/i, " "));
    return isNaN(t) ? NaN : t;
  }
  /* 每行：開始|結束|標題|是否全天|行事曆名稱（後兩欄可省略；標題裡有 | 也沒關係） */
  function parseShortcut(text) {
    const out = []; const bad = [];
    String(text || "").replace(/\r/g, "").split("\n").forEach((line, n) => {
      if (!line.trim()) return;
      const f = line.split("|").map(x => x.trim());
      const s = parseLooseDate(f[0]), e0 = parseLooseDate(f[1]);
      if (f.length < 3 || isNaN(s) || isNaN(e0)) { bad.push(n + 1); return; }
      let title, flag = "", cal = "";
      if (f.length >= 5) { cal = f[f.length - 1]; flag = f[f.length - 2]; title = f.slice(2, -2).join("|"); }
      else if (f.length === 4) { flag = f[3]; title = f[2]; }
      else title = f[2];
      const allDay = /^(是|1|true|yes)$/i.test(flag);
      out.push({ s, e: e0 <= s ? s + (allDay ? 86400000 : 3600000) : e0, title: title || "（無標題）", allDay, transparent: false, recurring: false, cal: cal || "iPhone" });
    });
    return { out, bad };
  }

  /* 示範用的 .ics：相對於開始日產生 */
  function demoIcs(startYmd) {
    const mon = parseYmd(startYmd);
    const dt = (off, h, m) => { const d = addDays(mon, off); return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}T${pad(h)}${pad(m)}00`; };
    const dd = off => { const d = addDays(mon, off); return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`; };
    return ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//demo//EN",
      "BEGIN:VEVENT", "UID:a1", "SUMMARY:生化學", "DTSTART:" + dt(0, 10, 0), "DTEND:" + dt(0, 12, 0), "RRULE:FREQ=WEEKLY;BYDAY=MO,WE", "END:VEVENT",
      "BEGIN:VEVENT", "UID:a2", "SUMMARY:醫院見習", "DTSTART:" + dt(3, 13, 0), "DTEND:" + dt(3, 17, 30), "RRULE:FREQ=WEEKLY;COUNT=3", "END:VEVENT",
      "BEGIN:VEVENT", "UID:a3", "SUMMARY:家教", "DTSTART:" + dt(1, 19, 0), "DTEND:" + dt(1, 21, 0), "RRULE:FREQ=WEEKLY", "END:VEVENT",
      "BEGIN:VEVENT", "UID:a4", "SUMMARY:剪頭髮", "DTSTART:" + dt(4, 10, 0), "DURATION:PT1H", "END:VEVENT",
      "BEGIN:VEVENT", "UID:a5", "SUMMARY:媽媽生日", "DTSTART;VALUE=DATE:" + dd(6), "DTEND;VALUE=DATE:" + dd(7), "END:VEVENT",
      "BEGIN:VEVENT", "UID:a6", "SUMMARY:可能去看展", "DTSTART:" + dt(12, 14, 0), "DTEND:" + dt(12, 17, 0), "TRANSP:TRANSPARENT", "END:VEVENT",
      "END:VCALENDAR"].join("\r\n");
  }

  /* 定案用的 .ics（UTC 時間，任何行事曆都能開） */
  function makeIcs(title, startMs, endMs, uidStr) {
    const z = ms => new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
    const escT = s => String(s).replace(/([\\;,])/g, "\\$1").replace(/\n/g, "\\n");
    return ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//jiutuan//ZH", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
      "BEGIN:VEVENT", "UID:" + uidStr, "DTSTAMP:" + z(Date.now()), "DTSTART:" + z(startMs), "DTEND:" + z(endMs), "SUMMARY:" + escT(title),
      "END:VEVENT", "END:VCALENDAR", ""].join("\r\n");
  }

  return { WD, pad, ymd, parseYmd, addDays, hm, md, esc, uid, tzWarn, wallToMs, parseIcs, expandEvents, mapGoogleEvent, parseLooseDate, parseShortcut, demoIcs, makeIcs };
});
