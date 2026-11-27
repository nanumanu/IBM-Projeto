/* Gráfico de dispersão do dinheiro (Sankey) em SVG puro, sem dependências. */
(function () {
  const BRL = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const COLORS = {
    origem: "#4589ff", suspeita: "#da1e28", recente: "#fa4d56", antiga: "#8d8d8d", parado: "#198038",
    entrada: "#a6c8ff", repasse: "#ff8389", neutro: "#c6c6c6", preservar: "#6fdc8c",
  };
  const RECENT_DAYS = 30;

  function build(flow) {
    const nodes = new Map();
    const links = [];
    const node = (id, o) => { if (!nodes.has(id)) nodes.set(id, { id, inV: 0, outV: 0, ...o }); return nodes.get(id); };
    const link = (a, b, v, kind, tip) => {
      if (v <= 0.005) return;
      links.push({ a, b, v, kind, tip });
      nodes.get(a).outV += v; nodes.get(b).inV += v;
    };

    const center = node("center", { col: 1, kind: "suspeita", title: flow.account_id, sub: flow.institution });
    flow.sources.forEach((s) => {
      const flag = s.disputed ? ` ⚑` : "";
      node("src:" + s.institution, { col: 0, kind: "origem", title: s.institution + flag,
        sub: BRL.format(s.amount), tip: `${s.institution}: ${s.transfers} transferência(s), ${BRL.format(s.amount)}` +
          (s.disputed ? ` · ${s.disputed} contestada(s) pela vítima` : "") });
      link("src:" + s.institution, "center", s.amount, "entrada", `${s.institution} → ${flow.account_id}: ${BRL.format(s.amount)}`);
    });

    flow.trail.forEach((d) => {
      const recent = d.account_age_days < RECENT_DAYS;
      const hops = recent ? d.forwarded_to.filter((f) => f.account_age_days < RECENT_DAYS) : [];
      const fwd = hops.reduce((t, f) => t + f.amount, 0);
      const k = fwd > d.received ? d.received / fwd : 1; // nunca desenha mais saída do que entrada
      node("d:" + d.account_id, { col: 2, kind: recent ? "recente" : "antiga", title: d.account_id,
        sub: `${d.institution} · conta de ${d.account_age_days} dias` + (recent && !d.forwarded_to.length ? " · não repassou" : ""),
        tip: `${d.account_id} (${d.institution}), conta de ${d.account_age_days} dias, recebeu ${BRL.format(d.received)}` });
      link("center", "d:" + d.account_id, d.received, recent ? "repasse" : "neutro",
        `${flow.account_id} → ${d.account_id}: ${BRL.format(d.received)}`);
      hops.forEach((f) => {
        node("f:" + f.account_id, { col: 3, kind: "recente", title: f.account_id,
          sub: `${f.institution} · conta de ${f.account_age_days} dias`,
          tip: `${f.account_id} (${f.institution}), conta de ${f.account_age_days} dias` });
        link("d:" + d.account_id, "f:" + f.account_id, f.amount * k, "repasse", `${d.account_id} → ${f.account_id}: ${BRL.format(f.amount)}`);
      });
      const rest = d.received - fwd * k;
      if (hops.length && rest > 1) {
        node("r:" + d.account_id, { col: 3, kind: "parado", title: `Ainda na ${d.account_id}`, sub: "ainda na conta",
          tip: `Cerca de ${BRL.format(rest)} ainda estão na ${d.account_id}` });
        link("d:" + d.account_id, "r:" + d.account_id, rest, "preservar", `Ainda na ${d.account_id}: ${BRL.format(rest)}`);
      }
    });
    if (flow.remaining > 1) {
      node("r:center", { col: 2, kind: "parado", title: `Ainda na ${flow.account_id}`, sub: "ainda na conta",
        tip: `Cerca de ${BRL.format(flow.remaining)} ainda estão na ${flow.account_id}` });
      link("center", "r:center", flow.remaining, "preservar", `Ainda na ${flow.account_id}: ${BRL.format(flow.remaining)}`);
    }
    center.sub = flow.institution;
    return { nodes: [...nodes.values()], links };
  }

  function render(flow, opts = {}) {
    if (!flow.inbound_total) {
      return `<p class="muted">A conta não recebeu dinheiro nas últimas 24 horas; não há dispersão para mostrar.</p>`;
    }
    const { nodes, links } = build(flow);
    if (opts.neutralRest) { nodes.forEach((n) => { if (n.kind === "parado") n.kind = "antiga"; }); links.forEach((l) => { if (l.kind === "preservar") l.kind = "neutro"; }); }
    const W = 1140, TOP = 16, BOT = 44, NW = 12;
    const COLX = [215, 450, 665, 925];
    const cols = [0, 1, 2, 3].map((c) => nodes.filter((n) => n.col === c));
    const nSrc = cols[0].length;
    const H = Math.max(380, nSrc * 34 + TOP + BOT);
    const GAP0 = 6, GAP = 30;
    const avail = H - TOP - BOT - GAP0 * Math.max(0, nSrc - 1);
    const scale = avail / flow.inbound_total;
    cols.forEach((list, c) => {
      const gap = c === 0 ? GAP0 : GAP;
      const hs = list.map((n) => Math.max(n.inV, n.outV) * scale);
      let y = TOP + (H - TOP - BOT - hs.reduce((a, b) => a + b, 0) - gap * Math.max(0, list.length - 1)) / 2;
      list.forEach((n, i) => { n.x = COLX[c]; n.y = y; n.h = Math.max(hs[i], 2); n.oy = y; n.iy = y; y += hs[i] + gap; });
    });
    const byId = Object.fromEntries(nodes.map((n) => [n.id, n]));
    const out = [`<svg class="sankey" viewBox="0 0 ${W} ${H}" role="img" aria-label="Gráfico do caminho do dinheiro da conta ${esc(flow.account_id)}">`];
    links.forEach((l) => {
      const a = byId[l.a], b = byId[l.b], h = l.v * scale;
      const x0 = a.x + NW, x1 = b.x, y0 = a.oy, y1 = b.iy, xm = (x0 + x1) / 2;
      a.oy += h; b.iy += h;
      out.push(`<path class="link" d="M${x0},${y0}C${xm},${y0} ${xm},${y1} ${x1},${y1}L${x1},${y1 + h}C${xm},${y1 + h} ${xm},${y0 + h} ${x0},${y0 + h}Z" fill="${COLORS[l.kind]}" fill-opacity=".5"><title>${esc(l.tip)}</title></path>`);
    });
    nodes.forEach((n) => {
      const cy = n.y + n.h / 2;
      const color = COLORS[n.kind];
      out.push(`<rect x="${n.x}" y="${n.y}" width="${NW}" height="${n.h}" rx="2" fill="${n.kind === "suspeita" && opts.centerColor ? opts.centerColor : color}"><title>${esc(n.tip || n.title)}</title></rect>`);
      const val = BRL.format(Math.max(n.inV, n.outV));
      if (n.col === 0) {
        out.push(`<text x="${n.x - 10}" y="${cy + 4}" text-anchor="end" font-size="13">${esc(n.title)} <tspan class="sub">· ${val}</tspan></text>`);
      } else {
        const big = n.kind === "suspeita";
        const tc = big && opts.centerColor ? opts.centerColor : n.kind === "parado" ? COLORS.parado : n.kind === "antiga" ? "#525252" : COLORS.suspeita;
        out.push(`<text x="${n.x + NW + 10}" y="${cy - (big ? 12 : 8)}" font-size="${big ? 17 : 14}" font-weight="600" fill="${tc}">${esc(n.title)}</text>`);
        out.push(`<text class="sub" x="${n.x + NW + 10}" y="${cy + (big ? 8 : 9)}" font-size="${big ? 15 : 13}" font-weight="${big ? 600 : 400}">${val}</text>`);
        out.push(`<text class="sub" x="${n.x + NW + 10}" y="${cy + (big ? 26 : 25)}" font-size="12">${esc(n.sub || "")}</text>`);
      }
    });
    out.push("</svg>");
    return out.join("");
  }

  window.SafeOneSankey = { render, COLORS };
})();
