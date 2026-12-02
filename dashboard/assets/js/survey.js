/* ============================================================
   Whatcha HQ — Survey tab (Website → Survey)

   The "Whatcha think?" taps on /whatchalookinat are saved as wla_poll events
   ({poll, answer, flavor}). This tab shows ALL of them (not just the selected
   date range), counts each person's latest answer once, lists every response,
   and exports the lot as CSV.
   ============================================================ */
(function () {
  if (typeof App === "undefined" || typeof WA === "undefined" || !WA.ui) return;
  const { panel, kpi, flag, place, devIco } = WA.ui;
  const H = (s) => esc(s);
  const n0 = (n) => (n || 0).toLocaleString("en-US");
  const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);

  const QUESTIONS = [
    { id: "flavor_in_hand", title: "Pouch in hand", sub: "Which one'd you grab?", answers: { tropical_punch: "Tropical Punch", peach_lemonade: "Peach Lemonade" } },
    { id: "rating", title: "Vibe check", sub: "How they rated it", answers: { obsessed: "Obsessed", into_it: "Into it", its_fine: "It's fine", not_for_me: "Not for me" } },
    { id: "next_flavor_name", title: "Name flavor #3", sub: "Cherry lime — what to call it", answers: { cherry_limeade: "Cherry Limeade", cherry_lime: "Cherry Lime" } },
  ];
  const qOf = (id) => QUESTIONS.find((q) => q.id === id) || { id, title: id, sub: "", answers: {} };
  const label = (q, a) => qOf(q).answers[a] || a;
  const FLAVOR = { tp: "Tropical Punch", pl: "Peach Lemonade" };

  const SV = { rows: null, error: "", loading: false, at: 0, shown: 50 };

  async function load() {
    const sb = WA.sb(), out = [];
    for (let from = 0; from < 50000; from += 1000) {
      const { data, error } = await sb.from("wa_events").select("ts,vid,name,path,props,city,region,country,device,is_bot")
        .in("name", ["wla_poll", "form_submit"]).order("ts", { ascending: false }).range(from, from + 999);
      if (error) throw error;
      out.push(...data);
      if (data.length < 1000) break;
    }
    return out.filter(WA.notMine).filter((r) => WA.includeBots || !r.is_bot);
  }

  function digest() {
    const polls = SV.rows.filter((r) => r.name === "wla_poll" && r.props && r.props.poll && r.props.answer);
    const latest = new Map(); // person+question → newest answer (rows are newest first)
    polls.forEach((r) => { const k = r.vid + "|" + r.props.poll; if (!latest.has(k)) latest.set(k, r); });
    const votes = [...latest.values()];
    const signups = new Set(SV.rows.filter((r) => r.name === "form_submit" && /whatchalookinat/.test(r.path || "")).map((r) => r.vid));
    const people = new Set(votes.map((r) => r.vid));
    const per = new Map(); votes.forEach((r) => per.set(r.vid, (per.get(r.vid) || 0) + 1));
    return { votes, signups, people, full: [...per.values()].filter((n) => n >= QUESTIONS.length).length };
  }
  const who = (vid) => { const i = (WA.ids || {})[vid]; return i ? i.name || i.email : ""; };

  WA.surveyPane = function () { return `<div id="sv-body"><div class="panel"><p class="muted" style="margin:0">Loading survey responses…</p></div></div>`; };

  WA.surveyPost = async function () {
    const paint = () => { const el = document.getElementById("sv-body"); if (el) el.innerHTML = render(); };
    if (SV.rows) paint();
    if (SV.loading || (SV.rows && Date.now() - SV.at < 30000)) return;
    SV.loading = true;
    try { SV.rows = await load(); SV.at = Date.now(); SV.error = ""; }
    catch (e) { SV.error = (e && e.message) || "Couldn't load responses."; }
    finally { SV.loading = false; }
    if (!SV.rows) SV.rows = [];
    paint();
  };

  function render() {
    if (SV.error && !SV.rows.length) return panel("Survey", "", `<div class="t-empty">${H(SV.error)}</div>`);
    const D = digest();
    const blocks = QUESTIONS.map((q) => {
      const v = D.votes.filter((r) => r.props.poll === q.id);
      const keys = [...new Set([...Object.keys(q.answers), ...v.map((r) => r.props.answer)])];
      const rows = keys.map((k) => ({ k, n: v.filter((r) => r.props.answer === k).length })).sort((a, b) => b.n - a.n);
      return panel(q.title, `${q.sub} · ${v.length} ${v.length === 1 ? "answer" : "answers"}`, rows.map((r) => `<div class="sv-row"><div class="sv-row__top"><span>${H(label(q.id, r.k))}</span><b>${r.n}<span class="muted"> · ${pct(r.n, v.length)}%</span></b></div><div class="sv-bar"><i style="width:${pct(r.n, v.length)}%"></i></div></div>`).join(""));
    }).join("");
    const shown = D.votes.slice(0, SV.shown);
    const table = shown.length ? `<div class="table-wrap"><table class="data wa-tbl"><thead><tr><th class="no-sort">When</th><th class="no-sort">Question</th><th class="no-sort">Answer</th><th class="no-sort">Who</th><th class="no-sort">Where</th><th class="no-sort">Scanned pouch</th></tr></thead><tbody>${shown.map((r) => `<tr><td class="mono">${new Date(r.ts).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</td><td>${H(qOf(r.props.poll).title)}</td><td><b>${H(label(r.props.poll, r.props.answer))}</b></td><td>${who(r.vid) ? H(who(r.vid)) : `<span class="muted">Visitor ${H(r.vid.slice(0, 6))}</span>`}</td><td>${devIco(r.device)} ${flag(r.country)} ${H(place(r))}</td><td class="muted">${H(FLAVOR[r.props.flavor] || "—")}</td></tr>`).join("")}</tbody></table></div>${D.votes.length > shown.length ? `<button class="wa-more" onclick="WA.surveyMore()">Show more (${D.votes.length - shown.length} left)</button>` : ""}` : `<div class="t-empty">No answers yet. They'll appear here as people tap on the Whatcha Lookin At page.</div>`;
    return `
      <div class="kpi-grid wa-kpis">
        ${kpi("People who answered", n0(D.people.size), "all time", "kpi--accent")}
        ${kpi("Answers", n0(D.votes.length), "latest answer per person per question")}
        ${kpi("Did all three", n0(D.full), `${pct(D.full, D.people.size)}% of respondents`, "kpi--teal")}
        ${kpi("Email signups there", n0(D.signups.size), "from the survey page")}
      </div>
      <div class="grid-2">${blocks}</div>
      ${panel("Every response", "newest first", table + `<button class="btn btn--ghost btn--sm" style="margin-top:12px" onclick="WA.surveyCsv()">⬇ Download CSV</button>`)}
      <p class="muted" style="font-size:12px;margin:6px 4px 0">Shows all time, not just the date range above. If someone changes their answer, only the newest counts here; the CSV has every tap. Your excluded devices are left out. Locations are approximate (from IP).</p>`;
  }
  WA.surveyMore = function () { SV.shown += 100; const el = document.getElementById("sv-body"); if (el) el.innerHTML = render(); };
  WA.surveyCsv = function () {
    const q = (v) => { let s = String(v == null ? "" : v); if (/^[=+\-@]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
    const lines = ["time,question,answer,who,visitor_id,city,region,country,scanned_pouch"].concat(
      SV.rows.filter((r) => r.name === "wla_poll" && r.props).map((r) => [r.ts, qOf(r.props.poll).title, label(r.props.poll, r.props.answer), who(r.vid), r.vid, r.city, r.region, r.country, FLAVOR[r.props.flavor] || ""].map(q).join(",")));
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" }));
    a.download = "whatcha-survey-responses.csv"; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };
})();
