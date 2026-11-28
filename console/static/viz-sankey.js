/* ==========================================================================
   Visualização 2: Diagrama Sankey Proporcional de Dispersão e Retenção MED 2.0
   Exibe conservação exata de volume financeiro (R$), não oculta contas antigas,
   destaca nós verdes de saldo preservável em cada camada e suporta clique/vínculo.
   ========================================================================== */
(function () {
  "use strict";

  const BRL = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
  const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const COLORS = {
    origin: "#3b82f6",
    originDisputed: "#dc2626",
    centerHigh: "#dc2626",
    centerMid: "#d97706",
    centerLow: "#059669",
    muleRecent: "#ef4444",
    established: "#64748b",
    retained: "#10b981",
  };

  function render(sankey, opts = {}) {
    const {
      score = 0,
      selectedNodeId = null,
      correlationFilter = null,
      dark = false,
    } = opts;

    if (!sankey || !sankey.inbound_total) {
      return `<div class="loading-box"><p>A conta não recebeu transferências nas últimas 24 horas; não há fluxo proporcional a exibir.</p></div>`;
    }

    const nodes = new Map();
    const links = [];
    const addNode = (id, obj) => {
      if (!nodes.has(id)) nodes.set(id, { id, inV: 0, outV: 0, ...obj });
      return nodes.get(id);
    };
    const addLink = (a, b, v, color, tip, meta = {}) => {
      if (v <= 0.01) return;
      links.push({ a, b, v, color, tip, ...meta });
      nodes.get(a).outV += v;
      nodes.get(b).inV += v;
    };

    const centerColor = score >= 85 ? COLORS.centerHigh : score >= 60 ? COLORS.centerMid : COLORS.centerLow;
    addNode("center", {
      col: 1,
      accountId: sankey.account_id,
      title: sankey.account_id,
      sub: sankey.institution_name,
      color: centerColor,
    });

    // Coluna 0: Origens agrupadas por instituição (com marcador de contestação e clique para conta)
    sankey.sources.forEach((s) => {
      const nid = `src:${s.institution}`;
      const hasDisp = s.disputed > 0;
      addNode(nid, {
        col: 0,
        accountId: s.account_ids?.[0] || null,
        title: `${s.institution}${hasDisp ? " ⚑" : ""}`,
        sub: `${s.transfers} TX${hasDisp ? ` · ${s.disputed} MED` : ""}`,
        color: hasDisp ? COLORS.originDisputed : COLORS.origin,
        disputed: hasDisp,
      });
      addLink(
        nid,
        "center",
        s.amount,
        hasDisp ? COLORS.originDisputed : COLORS.origin,
        `${s.institution} → ${sankey.account_id}: ${BRL.format(s.amount)} (${s.transfers} transferência(s))`,
        { hop: -1, disputed: hasDisp, txIds: s.tx_ids || [] }
      );
    });

    // Escala conservadora caso conta antiga tenha enviado mais do que entrou em 24h
    const outScale =
      sankey.outbound_total > sankey.inbound_total && sankey.outbound_total > 0
        ? sankey.inbound_total / sankey.outbound_total
        : 1;

    let hasCol3 = false;

    // Coluna 2: 1º Salto (TODAS as contas, recentes e antigas!) + Retenção Local
    sankey.hop1.forEach((d) => {
      const scaledRec = d.received * outScale;
      const isRecent = d.age_days < 30;
      const isOld = d.age_days >= 90;
      const col2Color = isRecent ? COLORS.muleRecent : isOld ? COLORS.established : COLORS.centerMid;
      const dId = `h1:${d.account_id}`;

      addNode(dId, {
        col: 2,
        accountId: d.account_id,
        title: d.account_id,
        sub: `${d.institution_name} · ${d.age_days}d`,
        color: col2Color,
        ageDays: d.age_days,
      });
      addLink(
        "center",
        dId,
        scaledRec,
        col2Color,
        `${sankey.account_id} → ${d.account_id} (${d.age_days}d): ${BRL.format(d.received)}`,
        { hop: 1, accountId: d.account_id, txIds: d.tx_ids || [] }
      );

      // Coluna 3: 2º Salto em cascata + Saldo retido no nó do 1º salto
      const rawFwdSum = d.hop2.reduce((t, x) => t + x.amount, 0);
      const h2Scale = rawFwdSum > scaledRec && rawFwdSum > 0 ? scaledRec / rawFwdSum : 1;
      let drawnH2 = 0;

      d.hop2.forEach((h2) => {
        hasCol3 = true;
        const v2 = h2.amount * h2Scale;
        drawnH2 += v2;
        const h2Recent = h2.age_days < 30;
        const h2Color = h2Recent ? COLORS.muleRecent : COLORS.established;
        const h2Id = `h2:${h2.account_id}`;
        addNode(h2Id, {
          col: 3,
          accountId: h2.account_id,
          title: `${h2.account_id}${h2Recent ? " · Retém" : ""}`,
          sub: `${h2.institution_name} · ${h2.age_days}d`,
          color: h2Color,
          isRetainedSink: true,
        });
        addLink(
          dId,
          h2Id,
          v2,
          h2Color,
          `2º Salto: ${d.account_id} → ${h2.account_id} (${h2.age_days}d): ${BRL.format(h2.amount)}`,
          { hop: 2, accountId: h2.account_id, txIds: h2.tx_ids || [] }
        );
      });

      const restD = scaledRec - drawnH2;
      if (d.hop2.length > 0 && restD > 1) {
        hasCol3 = true;
        const rId = `ret:${d.account_id}`;
        addNode(rId, {
          col: 3,
          accountId: d.account_id,
          title: `Parado em ${d.account_id}`,
          sub: "Preservável no 1º salto",
          color: isOld ? COLORS.established : COLORS.retained,
          isRetainedSink: true,
        });
        addLink(
          dId,
          rId,
          restD,
          isOld ? COLORS.established : COLORS.retained,
          `Saldo retido em ${d.account_id}: ${BRL.format(restD)}`,
          { hop: 1, retained: true, accountId: d.account_id }
        );
      }
    });

    if (sankey.retained_center > 1) {
      const rcId = `ret:${sankey.account_id}`;
      addNode(rcId, {
        col: 2,
        accountId: sankey.account_id,
        title: `Parado em ${sankey.account_id}`,
        sub: "Saldo local na conta foco",
        color: score >= 60 ? COLORS.retained : COLORS.established,
        isRetainedSink: true,
      });
      addLink(
        "center",
        rcId,
        sankey.retained_center,
        score >= 60 ? COLORS.retained : COLORS.established,
        `Saldo ainda retido na conta ${sankey.account_id}: ${BRL.format(sankey.retained_center)}`,
        { hop: 0, retained: true, accountId: sankey.account_id }
      );
    }

    const allNodes = [...nodes.values()];
    const W = 1040;
    const TOP = 44;
    const BOT = 26;
    const NW = 14;
    const COLX = hasCol3 ? [210, 430, 650, 865] : [235, 510, 775, 920];
    const COL_HEADERS = [
      { col: 0, x: COLX[0], label: "Origens (por Banco)" },
      { col: 1, x: COLX[1], label: "Conta Investigada" },
      { col: 2, x: COLX[2], label: "1º Salto / Retenção" },
      ...(hasCol3 ? [{ col: 3, x: COLX[3], label: "2º Salto / Retenção Cascata" }] : []),
    ];

    const cols = [0, 1, 2, 3].map((c) => allNodes.filter((n) => n.col === c));
    const nSrc = cols[0].length;
    const H = Math.max(350, nSrc * 30 + TOP + BOT);
    const GAP0 = 6;
    const GAP = 26;
    const avail = H - TOP - BOT - GAP0 * Math.max(0, nSrc - 1);
    const scale = avail / sankey.inbound_total;

    cols.forEach((list, c) => {
      if (!list.length) return;
      const gap = c === 0 ? GAP0 : GAP;
      const heights = list.map((n) => Math.max(n.inV, n.outV) * scale);
      const totalColH = heights.reduce((a, b) => a + b, 0) + gap * Math.max(0, list.length - 1);
      let y = TOP + Math.max(0, (H - TOP - BOT - totalColH) / 2);
      list.forEach((n, i) => {
        n.x = COLX[c];
        n.y = y;
        n.h = Math.max(heights[i], 3);
        n.oy = y;
        n.iy = y;
        y += heights[i] + gap;
      });
    });

    const byId = Object.fromEntries(allNodes.map((n) => [n.id, n]));
    const fg = dark ? "#f1f5f9" : "#0f172a";
    const subFg = dark ? "#94a3b8" : "#475569";

    const matchLink = (l) => {
      if (!correlationFilter || correlationFilter.type === "all") return true;
      if (correlationFilter.type === "inbound") return l.hop === -1;
      if (correlationFilter.type === "hops") return l.hop >= 1;
      if (correlationFilter.type === "disputed") return !!l.disputed;
      if (correlationFilter.type === "retained") return !!l.retained || l.hop === 2;
      if (correlationFilter.type === "account") return l.accountId === correlationFilter.value;
      if (correlationFilter.type === "tx") return (l.txIds || []).includes(correlationFilter.value);
      return true;
    };

    const out = [
      `<svg class="viz-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Diagrama Sankey proporcional da conta ${esc(sankey.account_id)}">`,
    ];

    // Cabeçalhos das colunas
    COL_HEADERS.forEach((ch) => {
      const anchor = ch.col === 0 ? "end" : "start";
      const tx = ch.col === 0 ? ch.x - 8 : ch.x;
      out.push(
        `<text x="${tx}" y="22" text-anchor="${anchor}" font-size="10.5" font-weight="700" fill="${subFg}" letter-spacing="0.04em">${esc(ch.label.toUpperCase())}</text>`
      );
    });

    // Fitas proporcionais
    links.forEach((l) => {
      const a = byId[l.a];
      const b = byId[l.b];
      const h = Math.max(1.5, l.v * scale);
      const x0 = a.x + NW;
      const x1 = b.x;
      const y0 = a.oy;
      const y1 = b.iy;
      const xm = (x0 + x1) / 2;
      a.oy += l.v * scale;
      b.iy += l.v * scale;
      const isDim = correlationFilter && !matchLink(l);
      const clickAttr = l.accountId ? `data-node-select="${esc(l.accountId)}"` : "";
      out.push(
        `<path class="sankey-link ${isDim ? "dimmed" : ""}" ${clickAttr} d="M${x0},${y0}C${xm},${y0} ${xm},${y1} ${x1},${y1}L${x1},${y1 + h}C${xm},${y1 + h} ${xm},${y0 + h} ${x0},${y0 + h}Z" fill="${l.color}" fill-opacity="${dark ? "0.45" : "0.38"}"><title>${esc(l.tip)}</title></path>`
      );
    });

    // Barras dos nós e rótulos
    allNodes.forEach((n) => {
      const cy = n.y + n.h / 2;
      const val = BRL.format(Math.max(n.inV, n.outV));
      const isSel = n.accountId && n.accountId === selectedNodeId;
      const clickAttr = n.accountId
        ? `data-node-select="${esc(n.accountId)}" data-node-dblpivot="${esc(n.accountId)}"`
        : "";
      out.push(
        `<g class="sankey-node ${isSel ? "highlighted" : ""}" ${clickAttr}>
          <title>${esc(`${n.title} · ${val} (${n.sub || ""})`)}</title>
          <rect x="${n.x}" y="${n.y}" width="${NW}" height="${n.h}" rx="2.5" fill="${n.color}" stroke="${isSel ? "#2563eb" : "none"}" stroke-width="2"/>`
      );
      if (n.col === 0) {
        out.push(
          `<text x="${n.x - 8}" y="${cy + 4}" text-anchor="end" font-size="11.5" font-weight="600" fill="${n.disputed ? COLORS.originDisputed : fg}">${esc(n.title)} <tspan font-family="IBM Plex Mono, monospace" font-weight="400" fill="${subFg}">· ${val}</tspan></text>`
        );
      } else {
        const isCenter = n.col === 1;
        out.push(
          `<text x="${n.x + NW + 9}" y="${cy - 6}" font-family="IBM Plex Mono, monospace" font-size="${isCenter ? 13.5 : 12}" font-weight="700" fill="${fg}">${esc(n.title)}</text>`,
          `<text x="${n.x + NW + 9}" y="${cy + 9}" font-family="IBM Plex Mono, monospace" font-size="11.5" font-weight="600" fill="${n.color}">${val}</text>`,
          `<text x="${n.x + NW + 9}" y="${cy + 22}" font-size="10.5" fill="${subFg}">${esc(n.sub || "")}</text>`
        );
      }
      out.push(`</g>`);
    });

    out.push("</svg>");
    return out.join("");
  }

  window.SafeOneSankey = { render, COLORS };
})();
