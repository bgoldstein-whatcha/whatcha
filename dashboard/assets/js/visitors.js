/* ============================================================
   Whatcha HQ — Visitors tab (Website → Visitors)

   Goes deeper on WHO is visiting and WHERE, using what the site already collects:
     • Map            – visit bubbles + your stockists + a 25-mile "reach" ring around each store
     • Demand vs stores – towns people visit from, how far the nearest stockist is, who used the store map
     • Businesses & schools – the organisation behind the network (home ISPs / data centres filtered out)
     • People         – one row per person (same email on two devices = one person), with store interest

   IP locations are approximate (city level) and the organisation lookup only knows the network a visit
   came from — not who sat at the keyboard. Treat both as strong hints, not facts.
   ============================================================ */
(function () {
  if (typeof App === "undefined" || typeof WA === "undefined" || !WA.ui || !WA.ui.loadLeaflet) return;
  const { panel, kpi, rankTable, loadLeaflet, baseMap, flag, place, ago, dur, devIco, CH_COLORS } = WA.ui;
  const H = (s) => esc(s);
  const n0 = (n) => (n || 0).toLocaleString("en-US");
  const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
  const plural = (n, w) => n + " " + w + (n === 1 ? "" : "s");
  const REACH = 25; // miles — "a store is close enough"
  const EXPAND = 100; // miles — a gap this close to an existing stockist is a realistic place to expand into
  const miles = (a, b, c, d) => {
    const R = 3958.8, r = Math.PI / 180, dLat = (c - a) * r, dLng = (d - b) * r;
    const x = Math.sin(dLat / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin(dLng / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
  };
  const isStoreEv = (e) => /^store_/.test(e.name || "");

  /* ---------- organisation type ---------- */
  const ORG = {
    school: { label: "School / university", color: "#27baad" },
    gov: { label: "Government", color: "#6b6b86" },
    biz: { label: "Business / organisation", color: "#f37847" },
    isp: { label: "Home / mobile internet", color: "#c8c8d8" },
    dc: { label: "Data centre / VPN", color: "#9b5de5" },
    unknown: { label: "Unknown", color: "#e5e5ee" },
  };
  function orgType(o) {
    const n = String(o || "").toLowerCase();
    if (!n) return "unknown";
    if (/universit|college|\bschool|institute of|academy|\.edu\b|board of education|polytechnic/.test(n)) return "school";
    if (/government|\bgov\b|department of|state of|county of|city of|town of|municipal|public library|united states|federal/.test(n)) return "gov";
    if (/amazon|\baws\b|google (cloud|llc)|microsoft|azure|digitalocean|\bovh|hetzner|linode|akamai|cloudflare|vultr|choopa|datacamp|data ?cent|hosting|\bcolo|\bcdn\b|\bvpn|proxy|m247|leaseweb|oracle|alibaba|tencent|contabo|scaleway|zscaler|cogent|nordvpn|mullvad|packet|server/.test(n)) return "dc";
    if (/comcast|xfinity|verizon|at&t|\batt\b|spectrum|charter|\bcox\b|frontier|optimum|altice|cablevision|t-mobile|sprint|lumen|centurylink|windstream|\brcn\b|google fiber|starlink|suddenlink|mediacom|astound|breezeline|consolidated|cricket|metro ?pcs|us cellular|mobile|wireless|telecom|broadband|\bcable\b|internet|telephone|fiber|\bisp\b/.test(n)) return "isp";
    return "biz";
  }

  /* ---------- how far to trust an IP location ----------
     An IP address only says where the *network* exits to the internet. We cross-check it three ways:
       1. Browser clock zone vs the IP's time zone — a VPN/proxy moves the IP but not the device's clock.
       2. The network name — data centres/VPNs/proxies aren't people's real locations; mobile carriers
          often exit through a hub in another city.
       3. The Vercel edge that answered — it's chosen by network proximity, so a far-off edge means the
          traffic was routed somewhere unexpected.
     Levels: ok = checks agree (still city-level), carrier = mobile network (approximate), bad = likely routed. */
  const EDGE = { iad1: [39.0, -77.5], cle1: [41.5, -81.7], sfo1: [37.8, -122.4], pdx1: [45.6, -122.7], dfw1: [32.8, -96.8], lhr1: [51.5, -0.1], cdg1: [48.9, 2.4], fra1: [50.1, 8.7], arn1: [59.3, 18.1], dub1: [53.3, -6.3], hnd1: [35.7, 139.7], kix1: [34.7, 135.5], icn1: [37.6, 127.0], sin1: [1.35, 103.8], syd1: [-33.9, 151.2], bom1: [19.1, 72.9], gru1: [-23.5, -46.6], hkg1: [22.3, 114.2], cpt1: [-33.9, 18.4], dxb1: [25.2, 55.3] };
  const offMin = (tz, ts) => {
    try {
      const v = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "longOffset" }).formatToParts(new Date(ts)).find((x) => x.type === "timeZoneName").value;
      const m = /GMT([+-])(\d{2}):?(\d{2})?/.exec(v); return m ? (m[1] === "-" ? -1 : 1) * (+m[2] * 60 + +(m[3] || 0)) : 0;
    } catch (e) { return null; }
  };
  const CARRIER = /t-mobile|verizon wireless|cellco|at&t mobility|\bsprint\b|us cellular|cricket|metro ?pcs|boost mobile|mobility|\bmobile\b|wireless/i;
  function geoQuality(r) {
    if (!r || r.lat == null || r.lon == null) return { level: "unknown", label: "No location", reasons: ["No IP location was available."] };
    const bad = [], soft = [];
    const type = orgType(r.org);
    if (type === "dc") bad.push(`Network is a data centre / VPN / proxy (${r.org}) — the IP isn't where the person is.`);
    if (r.timezone && r.tz) {
      const a = offMin(r.timezone, r.ts || Date.now()), b = offMin(r.tz, r.ts || Date.now());
      if (a != null && b != null && Math.abs(a - b) >= 60) bad.push(`Their device clock is in ${r.tz} but the IP says ${r.timezone} — typical of a VPN, proxy or corporate gateway.`);
    }
    const e = EDGE[r.edge_region];
    if (e && r.country === "US") { const d = miles(e[0], e[1], +r.lat, +r.lon); if (d > 2200) bad.push(`Served by the ${r.edge_region} edge ${Math.round(d).toLocaleString("en-US")} mi from the IP's location — traffic was routed oddly.`); }
    if (bad.length) return { level: "bad", label: "Doubtful — likely routed", reasons: bad };
    if (CARRIER.test(r.org || "") || (r.device === "mobile" && /cellular|2g|3g|4g/i.test(r.connection || ""))) soft.push("On a mobile carrier — carriers often exit through a hub in a nearby (sometimes distant) city, so treat this as a region, not a town.");
    if (soft.length) return { level: "carrier", label: "Approximate — mobile carrier", reasons: soft };
    const ok = [];
    if (r.timezone && r.tz) ok.push("Device clock and IP time zone agree.");
    if (type === "isp" || type === "biz" || type === "school" || type === "gov") ok.push("Network looks like a normal home / office connection.");
    if (!r.org) ok.push("Network name unknown (no IPINFO_TOKEN), so only the time-zone check ran.");
    return { level: "ok", label: "Consistent — city-level", reasons: ok.length ? ok : ["No red flags found."] };
  }
  WA.geoQuality = geoQuality;
  const Q_COL = { ok: "#27baad", carrier: "#e6cf00", bad: "#e0457b", unknown: "#c8c8d8" };

  /* ---------- compute everything once per render ---------- */
  function stockists() {
    try { return DB.stores().filter((s) => s.status === "active" && s.show_on_map !== false && s.lat != null && s.lng != null); } catch (e) { return []; }
  }
  function nearest(lat, lon, list) {
    let best = null;
    for (const s of list) { const d = miles(lat, lon, +s.lat, +s.lng); if (!best || d < best.d) best = { s, d }; }
    return best;
  }

  function compute(A) {
    const stores = stockists();
    const sess = A.sess.slice();
    sess.forEach((s) => { s._q = geoQuality(s.first); s._storeUse = s.evs.some(isStoreEv); s._dirs = s.evs.filter((e) => e.name === "store_directions").length; s._sel = s.evs.filter((e) => e.name === "store_select").length; });

    // ----- towns -----
    const towns = new Map(), shaky = new Map();
    sess.forEach((s) => {
      const f = s.first;
      if (f.lat == null || f.lon == null) return;
      if (s._q.level === "bad") { // routed / VPN: keep out of demand numbers, draw separately
        const k2 = [f.city, f.region, f.country].join("|"); let g2 = shaky.get(k2);
        if (!g2) { g2 = { label: place(f), lat: +f.lat, lon: +f.lon, country: f.country, visitors: new Set(), sessions: 0, why: s._q.reasons[0] }; shaky.set(k2, g2); }
        g2.visitors.add(s.vid); g2.sessions++; return;
      }
      const key = [f.city, f.region, f.country].join("|");
      let g = towns.get(key);
      if (!g) { g = { key, label: place(f), country: f.country, lat: +f.lat, lon: +f.lon, visitors: new Set(), sessions: 0, pv: 0, storeUsers: new Set(), dirs: 0, channels: {} }; towns.set(key, g); }
      g.visitors.add(s.vid); g.sessions++; g.pv += s.pvs.length; g.dirs += s._dirs; if (s._storeUse) g.storeUsers.add(s.vid);
      g.channels[f.channel] = (g.channels[f.channel] || 0) + 1;
    });
    const townList = [...towns.values()].map((g) => {
      const nr = g.country === "US" && stores.length ? nearest(g.lat, g.lon, stores) : null;
      return { ...g, visitors: g.visitors.size, storeUsers: g.storeUsers.size, near: nr, gap: !!(nr && nr.d > REACH), foreign: g.country !== "US" };
    });

    // ----- orgs -----
    const orgs = new Map();
    sess.forEach((s) => {
      const o = (s.first.org || "").trim(); if (!o) return;
      let g = orgs.get(o);
      if (!g) { g = { key: o, type: orgType(o), visitors: new Set(), sessions: 0, pv: 0, engaged: 0, last: 0, cities: new Map(), pages: new Map(), conv: 0 }; orgs.set(o, g); }
      g.visitors.add(s.vid); g.sessions++; g.pv += s.pvs.length; g.engaged += s.engaged; g.last = Math.max(g.last, s.end); if (s.converted) g.conv++;
      const c = place(s.first); g.cities.set(c, (g.cities.get(c) || 0) + 1);
      s.pvs.forEach((p) => g.pages.set(p.path, (g.pages.get(p.path) || 0) + 1));
    });
    const orgList = [...orgs.values()].map((g) => ({ ...g, visitors: g.visitors.size, topCity: [...g.cities.entries()].sort((a, b) => b[1] - a[1])[0], topPage: [...g.pages.entries()].sort((a, b) => b[1] - a[1])[0] }))
      .sort((a, b) => b.engaged - a.engaged || b.pv - a.pv);

    // ----- people (same email on several devices = one person) -----
    const idByVid = WA.ids || {};
    const keyOf = (vid) => { const i = idByVid[vid]; return i && i.email ? "e:" + String(i.email).toLowerCase() : "v:" + vid; };
    const people = new Map();
    sess.forEach((s) => {
      const k = keyOf(s.vid);
      let p = people.get(k);
      if (!p) { const i = idByVid[s.vid]; p = { key: k, vids: new Set(), id: i || null, sess: [], pv: 0, engaged: 0, last: 0, selects: 0, dirs: 0, conv: false, maxVisit: 1, stores: new Map() }; people.set(k, p); }
      p.vids.add(s.vid); p.sess.push(s); p.pv += s.pvs.length; p.engaged += s.engaged; p.last = Math.max(p.last, s.end);
      p.selects += s._sel; p.dirs += s._dirs; if (s.converted) p.conv = true; p.maxVisit = Math.max(p.maxVisit, s.first.visit_num || 1);
      if (!p.id && idByVid[s.vid]) p.id = idByVid[s.vid];
      s.evs.forEach((e) => { if ((e.name === "store_select" || e.name === "store_directions") && e.props && e.props.store) { const o = p.stores.get(e.props.store) || { sel: 0, dir: 0 }; if (e.name === "store_directions") o.dir++; else o.sel++; p.stores.set(e.props.store, o); } });
    });
    const peopleList = [...people.values()].map((p) => {
      p.sess.sort((a, b) => b.end - a.end);
      const f = p.sess[0].first;
      const nr = f.lat != null && f.country === "US" && stores.length ? nearest(+f.lat, +f.lon, stores) : null;
      return { ...p, vid: p.sess[0].vid, f, devices: p.vids.size, near: nr, returning: p.sess.length > 1 || p.maxVisit > 1, q: p.sess[0]._q, intent: p.dirs > 0 || p.selects > 0,
        hot: p.engaged >= 60000 && p.pv >= 3, score: p.dirs * 6 + p.selects * 2 + (p.conv ? 10 : 0) + (p.id ? 4 : 0) + p.sess.length * 2 + Math.min(10, p.engaged / 30000) };
    }).sort((a, b) => b.score - a.score || b.last - a.last);

    const shakyList = [...shaky.values()].map((g) => ({ ...g, visitors: g.visitors.size }));
    const qc = { ok: 0, carrier: 0, bad: 0, unknown: 0 }; sess.forEach((s) => qc[s._q.level]++);
    const why = new Map(); sess.forEach((s) => { if (s._q.level === "bad" || s._q.level === "carrier") { const k = s._q.level === "carrier" ? "Mobile carrier (approximate)" : /data centre/.test(s._q.reasons[0]) ? "Data centre / VPN / proxy" : /clock/.test(s._q.reasons[0]) ? "Device clock ≠ IP time zone" : "Routed through a far-off edge"; why.set(k, (why.get(k) || 0) + 1); } });
    return { stores, sess, townList, shakyList, qc, why, orgList, peopleList };
  }

  /* ---------- state ---------- */
  WA._pp = WA._pp || { view: "map", layers: { visits: true, stores: true, reach: true, shaky: false }, orgFilter: "real", pFilter: "all", pQ: "", shown: 40 };
  WA.ppSet = function (patch) { Object.assign(this._pp, patch); this.renderBody(); };

  /* ---------- the pane ---------- */
  WA.peoplePane = function (A) {
    const D = (this._ppData = compute(A));
    const pp = this._pp;
    const us = D.townList.filter((t) => !t.foreign && t.near);
    const usVisitors = us.reduce((a, t) => a + t.visitors, 0);
    const covered = us.filter((t) => !t.gap).reduce((a, t) => a + t.visitors, 0);
    const known = D.peopleList.filter((p) => p.id).length;
    const returning = D.peopleList.filter((p) => p.returning).length;
    const bizSess = D.orgList.filter((o) => ["biz", "school", "gov"].includes(o.type)).reduce((a, o) => a + o.sessions, 0);
    const views = [["map", "🗺️ Map"], ["demand", "📍 Demand vs stores"], ["orgs", "🏢 Businesses & schools"], ["people", "🧑 People"]];
    return `
      <div class="kpi-grid wa-kpis">
        ${kpi("People", n0(D.peopleList.length), `${n0(known)} identified by name/email`, "kpi--accent", "", "Unique people in this period. The same email on two devices counts once.")}
        ${kpi("Coming back", n0(returning), `${pct(returning, D.peopleList.length)}% of people`, "kpi--teal", "", "People with more than one visit.")}
        ${kpi("Near a stockist", usVisitors ? pct(covered, usVisitors) + "%" : "—", `US visitors within ${REACH} mi of a store`, "", "", "Share of US visitors whose approximate location is within 25 miles of an active, mapped store.")}
        ${kpi("Location confidence", pct(D.qc.ok, D.sess.length) + "%", `${n0(D.qc.bad)} routed / VPN · ${n0(D.qc.carrier)} mobile carrier`, "", "", "Share of visits whose IP location passed every cross-check. Routed/VPN visits are kept out of the demand numbers.")}
        ${kpi("Towns", n0(D.townList.length), `${n0(D.townList.filter((t) => t.gap).length)} with no store near`, "", "", "Towns visitors came from (routed/VPN visits excluded).")}
        ${kpi("Business / school visits", n0(bizSess), `${n0(D.orgList.filter((o) => ["biz", "school", "gov"].includes(o.type)).length)} organisations`, "", "", "Visits from a company, school or government network (not home internet or a data centre).")}
      </div>
      <div class="wa-tabs wv-views">${views.map(([id, l]) => `<button class="${pp.view === id ? "on" : ""}" onclick="WA.ppSet({view:'${id}'})">${l}</button>`).join("")}</div>
      <div id="wv-body"></div>`;
  };

  WA.peoplePost = function () {
    const el = document.getElementById("wv-body"); if (!el || !this._ppData) return;
    const v = this._pp.view;
    if (this._vmap) { try { this._vmap.remove(); } catch (e) {} this._vmap = null; }
    el.innerHTML = ({ map: mapView, demand: demandView, orgs: orgsView, people: peopleView })[v](this._ppData);
    if (v === "map") drawMap(this._ppData);
    if (v === "people") WA.ppList();
  };

  /* ---------- 1. map ---------- */
  function mapView(D) {
    const L_ = WA._pp.layers;
    const chk = (k, label) => `<label class="wv-chk"><input type="checkbox" ${L_[k] ? "checked" : ""} onchange="WA._pp.layers.${k}=this.checked;WA.peoplePost()"> ${label}</label>`;
    const gaps = D.townList.filter((t) => t.gap && t.near.d <= EXPAND).sort((a, b) => b.visitors - a.visitors).slice(0, 5);
    return `<div class="panel"><div class="panel__head"><h3>Visitors and stockists</h3><span class="spacer"></span>
        <span class="wv-layers">${chk("visits", "Visitors")}${chk("stores", "Stores")}${chk("reach", `${REACH}-mile reach`)}${chk("shaky", "Doubtful locations")}</span></div>
        <div id="wv-map" class="wa-map wv-map"></div>
        <div class="wv-legend muted"><span><i style="background:#0526c5"></i> visitors with a store nearby</span><span><i style="background:#e0457b"></i> visitors with <b>no store within ${REACH} mi</b></span><span><i style="background:#1a1a2e;border-radius:3px"></i> stockist</span><span><i style="background:#fff;border:2px dashed #6b6b86"></i> doubtful (VPN / routed) — not counted</span></div>
        ${gaps.length ? `<p class="muted" style="margin:10px 2px 0;font-size:13px">Best places to expand: ${gaps.map((t) => `<b>${H(t.label)}</b> (${plural(t.visitors, "visitor")}, ~${Math.round(t.near.d)} mi)`).join(" · ")}</p>` : ""}
      </div>`;
  }
  async function drawMap(D) {
    const el = document.getElementById("wv-map"); if (!el) return;
    try { await loadLeaflet(); } catch (e) { el.innerHTML = `<div class="t-empty">Map couldn't load.</div>`; return; }
    if (!document.body.contains(el)) return;
    if (WA._vmap) { try { WA._vmap.remove(); } catch (e) {} }
    const map = (WA._vmap = baseMap(el));
    const lay = WA._pp.layers, bounds = [];
    if (lay.reach) D.stores.forEach((s) => L.circle([+s.lat, +s.lng], { radius: REACH * 1609.34, color: "#1a1a2e", weight: 1, opacity: 0.35, fillColor: "#27baad", fillOpacity: 0.07, interactive: false }).addTo(map));
    if (lay.visits) {
      const max = Math.max(1, ...D.townList.map((t) => t.visitors));
      D.townList.slice().sort((a, b) => b.visitors - a.visitors).forEach((t) => {
        const top = Object.entries(t.channels).sort((a, b) => b[1] - a[1])[0];
        L.circleMarker([t.lat, t.lon], { radius: 6 + Math.sqrt(t.visitors / max) * 20, color: t.gap ? "#e0457b" : "#0526c5", weight: 2, fillColor: t.gap ? "#e0457b" : "#0526c5", fillOpacity: 0.45 })
          .bindPopup(`<b>${flag(t.country)} ${H(t.label)}</b><br>${plural(t.visitors, "visitor")} · ${plural(t.sessions, "visit")}${t.storeUsers ? ` · ${t.storeUsers} used the store map` : ""}${t.dirs ? ` · ${plural(t.dirs, "directions tap")}` : ""}<br>${t.near ? `Closest stockist: <b>${H(t.near.s.name)}</b> (${Math.round(t.near.d)} mi)` : ""}<br><span style="color:#6b6b86">Mostly ${H(top ? top[0] : "")}</span>`)
          .addTo(map);
        if (!t.foreign && (!t.near || t.near.d <= 250)) bounds.push([t.lat, t.lon]); // frame the home region; far-flung visits stay reachable by zooming out
      });
    }
    if (lay.shaky) D.shakyList.forEach((t) => L.circleMarker([t.lat, t.lon], { radius: 6 + Math.min(10, t.visitors * 2), color: "#6b6b86", weight: 2, dashArray: "4 3", fillColor: "#fff", fillOpacity: 0.3 })
      .bindPopup(`<b>${flag(t.country)} ${H(t.label)}</b><br>${plural(t.visitors, "visitor")} — <span style="color:#a02050">location doubtful</span><br><span style="color:#6b6b86">${H(t.why)}</span>`).addTo(map));
    if (lay.stores) D.stores.forEach((s) => {
      L.marker([+s.lat, +s.lng], { icon: L.divIcon({ className: "", html: `<div class="wv-pin"></div>`, iconSize: [12, 12], iconAnchor: [6, 6] }) }).bindPopup(`<b>${H(s.name)}</b><br>${H([s.city, s.state].filter(Boolean).join(", "))}`).addTo(map);
      bounds.push([+s.lat, +s.lng]);
    });
    if (bounds.length > 1) map.fitBounds(bounds, { padding: [30, 30], maxZoom: 9 });
    else if (bounds.length) map.setView(bounds[0], 8);
    else map.setView([41.0, -73.5], 7);
    setTimeout(() => WA._vmap && WA._vmap.invalidateSize(), 50);
  }

  /* ---------- 2. demand vs stores ---------- */
  function demandView(D) {
    const us = D.townList.filter((t) => !t.foreign);
    const allGaps = us.filter((t) => t.gap);
    const gaps = allGaps.filter((t) => t.near.d <= EXPAND).sort((a, b) => (b.storeUsers - a.storeUsers) || (b.visitors - a.visitors));
    const faraway = allGaps.filter((t) => t.near.d > EXPAND).sort((a, b) => b.visitors - a.visitors);
    const near = us.filter((t) => !t.gap && t.near).sort((a, b) => b.visitors - a.visitors);
    const foreign = D.townList.filter((t) => t.foreign).reduce((a, t) => a + t.visitors, 0);
    const gapPeople = gaps.reduce((a, t) => a + t.visitors, 0), gapUsers = gaps.reduce((a, t) => a + t.storeUsers, 0);
    const ins = [];
    if (gaps.length) ins.push(`<b>${plural(gapPeople, "visitor")}</b> came from ${plural(gaps.length, "town")} with no stockist within ${REACH} miles but one within ${EXPAND}${gapUsers ? `, and <b>${gapUsers}</b> of them used the store map and found nothing close` : ""}.`);
    if (gaps[0]) ins.push(`Top place to open next: <b>${H(gaps[0].label)}</b> — ${plural(gaps[0].visitors, "visitor")}, closest stockist <b>${H(gaps[0].near.s.name)}</b> is ~${Math.round(gaps[0].near.d)} mi away.`);
    const hotNear = near.filter((t) => t.visitors >= 2 && t.storeUsers === 0).slice(0, 3);
    if (hotNear.length) ins.push(`Stores are nearby but visitors from ${hotNear.map((t) => `<b>${H(t.label)}</b>`).join(", ")} never opened the store map — a nudge (QR sticker, shelf sign, "find us at…" email) could convert them.`);
    if (faraway.length) ins.push(`${plural(faraway.reduce((a, t) => a + t.visitors, 0), "visitor")} came from ${plural(faraway.length, "town")} more than ${EXPAND} miles from any stockist (travellers, friends of the brand, or online interest) — shown separately below.`);
    if (foreign) ins.push(`${plural(foreign, "visitor")} came from outside the US, where you can't sell yet — left out of the table.`);
    if (!D.stores.length) ins.push(`No active stores have map coordinates yet, so distances can't be worked out.`);
    const rowHtml = (t) => `<tr><td><b>${H(t.label)}</b></td><td class="num mono">${t.visitors}</td><td class="num mono">${t.sessions}</td><td class="num mono">${t.storeUsers}</td><td class="num mono">${t.dirs}</td><td>${t.near ? `${H(t.near.s.name)}` : "—"}</td><td class="num mono">${t.near ? Math.round(t.near.d) + " mi" : "—"}</td></tr>`;
    const head = `<thead><tr><th class="no-sort">Town</th><th class="no-sort num">People</th><th class="no-sort num">Visits</th><th class="no-sort num">Used store map</th><th class="no-sort num">Directions</th><th class="no-sort">Closest stockist</th><th class="no-sort num">Distance</th></tr></thead>`;
    return `${panel("What this tells you", "demand vs where you're sold", ins.length ? `<ul class="stm-ins">${ins.map((t) => `<li>${t}</li>`).join("")}</ul>` : `<p class="muted" style="margin:0">Takeaways appear once visitors have come from a few towns.</p>`)}
      ${panel(`Where to open next`, `no stockist within ${REACH} miles, but one within ${EXPAND} — your pitch list`, gaps.length ? `<div class="table-wrap"><table class="data wa-tbl">${head}<tbody>${gaps.slice(0, 25).map(rowHtml).join("")}</tbody></table></div>` : `<div class="t-empty">No towns yet that are ${REACH}–${EXPAND} miles from your stockists.</div>`)}
      ${faraway.length ? panel(`Far from any stockist`, `more than ${EXPAND} miles away — interest outside your territory`, `<div class="table-wrap"><table class="data wa-tbl">${head}<tbody>${faraway.slice(0, 15).map(rowHtml).join("")}</tbody></table></div>`) : ""}
      ${panel(`Towns with a store nearby`, "where Whatcha is already easy to find", near.length ? `<div class="table-wrap"><table class="data wa-tbl">${head}<tbody>${near.slice(0, 25).map(rowHtml).join("")}</tbody></table></div>` : `<div class="t-empty">No data yet.</div>`)}
      ${panel("How much to trust these locations", "IP location cross-checks", `<div class="wv-q3">${[["ok", "Consistent"], ["carrier", "Mobile carrier"], ["bad", "Doubtful"], ["unknown", "No location"]].map(([k, l]) => `<div><i style="background:${Q_COL[k]}"></i><b>${D.qc[k]}</b> ${l}<span class="muted"> · ${pct(D.qc[k], D.sess.length)}%</span></div>`).join("")}</div>${D.why.size ? `<ul class="stm-ins">${[...D.why.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => `<li><b>${n}</b> × ${H(k)}</li>`).join("")}</ul>` : ""}<p class="muted" style="font-size:12px;margin:8px 0 0">Doubtful visits (VPN, proxy, data centre, mismatched clock, odd routing) are left out of the towns above and the gap analysis. "Consistent" still means city-level: the checks catch routing tricks, not a wrong city from the ISP's own database.</p>`)}
      <p class="muted" style="font-size:12px;margin:6px 4px 0">Locations come from the visitor's IP address and are approximate (usually the nearest city or ISP hub, not the street). Distances are straight-line.</p>`;
  }

  /* ---------- 3. businesses & schools ---------- */
  function orgsView(D) {
    const f = WA._pp.orgFilter;
    const sets = { real: ["biz", "school", "gov"], isp: ["isp"], dc: ["dc"], all: Object.keys(ORG) };
    const chips = [["real", "Businesses, schools & government"], ["isp", "Home / mobile internet"], ["dc", "Data centres / VPN"], ["all", "Everything"]];
    const list = D.orgList.filter((o) => sets[f].includes(o.type));
    if (!D.orgList.length) return panel("Businesses & schools", "", `<div class="t-empty">No network/organisation data yet. Add a free <b>IPINFO_TOKEN</b> in Vercel → Settings → Environment Variables to see the company or school behind each visit.</div>`);
    const rows = list.slice(0, 40).map((o) => `<tr class="clickable" onclick="WA.addFilter('org', ${H(JSON.stringify(o.key))})">
        <td><b>${H(o.key)}</b></td><td><span class="chip chip--sm" style="background:${ORG[o.type].color};${o.type === "isp" || o.type === "unknown" ? "" : "color:#fff"}">${H(ORG[o.type].label)}</span></td>
        <td class="num mono">${o.visitors}</td><td class="num mono">${o.sessions}</td><td class="num mono">${o.pv}</td><td class="num mono">${dur(o.engaged)}</td>
        <td class="muted">${o.topCity ? H(o.topCity[0]) : ""}</td><td class="mono muted">${o.topPage ? H(o.topPage[0]) : ""}</td><td class="muted">${ago(new Date(o.last).toISOString())}</td></tr>`).join("");
    return `<div class="wa-tabs">${chips.map(([id, l]) => `<button class="${f === id ? "on" : ""}" onclick="WA.ppSet({orgFilter:'${id}'})">${l}</button>`).join("")}</div>
      ${panel("Organisations visiting", `${list.length} found · tap one to filter the whole dashboard to it`, list.length ? `<div class="table-wrap"><table class="data wa-tbl"><thead><tr><th class="no-sort">Organisation</th><th class="no-sort">Type</th><th class="no-sort num">People</th><th class="no-sort num">Visits</th><th class="no-sort num">Pageviews</th><th class="no-sort num">Engaged</th><th class="no-sort">Mostly from</th><th class="no-sort">Top page</th><th class="no-sort">Last seen</th></tr></thead><tbody>${rows}</tbody></table></div>` : `<div class="t-empty">Nothing in this group yet.</div>`)}
      <p class="muted" style="font-size:12px;margin:6px 4px 0">This is the organisation that owns the network a visit came from — a good hint that, say, a distributor or a university is looking at you, but it can't tell you who it was, and people on work VPNs or remote from home show up as their provider. Types are guessed from the name.</p>`;
  }

  /* ---------- 4. people ---------- */
  function peopleView(D) {
    const f = WA._pp.pFilter;
    const chips = [["all", "Everyone", D.peopleList.length], ["id", "Identified", D.peopleList.filter((p) => p.id).length], ["ret", "Coming back", D.peopleList.filter((p) => p.returning).length], ["intent", "Looked at stores", D.peopleList.filter((p) => p.intent).length], ["hot", "Highly engaged", D.peopleList.filter((p) => p.hot).length]];
    return `<div class="panel"><div class="panel__head"><h3>People</h3><span class="spacer"></span><input type="search" class="input wv-q" placeholder="Search name, email, town, network…" value="${H(WA._pp.pQ)}" oninput="WA._pp.pQ=this.value;WA._pp.shown=40;WA.ppList()"></div>
      <div class="wa-tabs">${chips.map(([id, l, n]) => `<button class="${f === id ? "on" : ""}" onclick="WA._pp.pFilter='${id}';WA._pp.shown=40;WA.peoplePost()">${l} <span class="muted">${n}</span></button>`).join("")}</div>
      <div id="wv-plist"></div></div>`;
  }
  WA.ppList = function () {
    const el = document.getElementById("wv-plist"); if (!el || !this._ppData) return;
    const pp = this._pp, q = pp.pQ.trim().toLowerCase();
    let list = this._ppData.peopleList.filter((p) => ({ all: () => true, id: () => p.id, ret: () => p.returning, intent: () => p.intent, hot: () => p.hot })[pp.pFilter]());
    if (q) list = list.filter((p) => [p.id && p.id.name, p.id && p.id.email, p.f.city, p.f.region, p.f.org, p.vid].filter(Boolean).join(" ").toLowerCase().includes(q));
    const shown = list.slice(0, pp.shown);
    el.innerHTML = shown.length ? `<div class="wa-sessions">${shown.map((p) => {
      const name = p.id ? H(p.id.name || p.id.email) : `Visitor ${H(p.vid.slice(0, 6))}`;
      const stores = [...p.stores.entries()].sort((a, b) => (b[1].dir - a[1].dir) || (b[1].sel - a[1].sel)).slice(0, 3).map(([n, o]) => `${H(n)}${o.dir ? " 🧭" : ""}`).join(", ");
      const badges = [p.conv ? `<span class="chip chip--sm wv-b wv-b--ok">submitted form</span>` : "", p.dirs ? `<span class="chip chip--sm wv-b wv-b--hot">asked for directions</span>` : "", p.returning ? `<span class="chip chip--sm wv-b">returning</span>` : "", p.devices > 1 ? `<span class="chip chip--sm wv-b">${p.devices} devices</span>` : "", p.q.level === "bad" ? `<span class="chip chip--sm wv-b wv-b--bad" title="${H(p.q.reasons[0])}">location doubtful</span>` : p.q.level === "carrier" ? `<span class="chip chip--sm wv-b" title="${H(p.q.reasons[0])}">mobile carrier</span>` : ""].join(" ");
      return `<button class="wa-sess" onclick="WA.visitorModal(${H(JSON.stringify(p.vid))})">
        <div class="wa-sess__top"><span class="wa-sess__loc"><b>${name}</b></span>${badges}<span class="spacer"></span><span class="muted">${ago(new Date(p.last).toISOString())}</span></div>
        <div class="wa-sess__who">${flag(p.f.country)} ${H(place(p.f))}${p.near ? ` <span class="muted">· ${Math.round(p.near.d)} mi from ${H(p.near.s.name)}</span>` : ""}${p.f.org ? " · " + H(p.f.org) : ""} · ${devIco(p.f.device)} ${H(p.f.browser || "")}</div>
        <div class="wa-sess__meta muted">${plural(p.sess.length, "visit")} · ${plural(p.pv, "page")} · ${dur(p.engaged)} engaged${p.maxVisit > 1 ? ` · ${p.maxVisit} lifetime visits` : ""}${stores ? ` · stores: ${stores}` : ""}</div>
      </button>`;
    }).join("")}</div>${list.length > shown.length ? `<button class="btn btn--ghost btn--sm" style="margin-top:12px" onclick="WA._pp.shown+=60;WA.ppList()">Show more (${list.length - shown.length} left)</button>` : ""}` : `<div class="t-empty">Nobody matches.</div>`;
  };
})();
