/* ==========================================================================
   Visualização 1: Grafo Estruturado de Vínculos e Camadas Multi-Salto
   Organiza contas por camada causal (-2, -1, 0, +1, +2, +3), destaca idade
   cadastral, contestações MED e barra de saldo retido vs. repassado em cada nó.
   ========================================================================== */
(function () {
  "use strict";

  const BRL = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });
  const BRL_FULL = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
  const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const LAYER_TITLES = {
    "-2": "Origem Inicial (-2 Saltos)",
    "-1": "Origens Diretas (Fan-In)",
    "0": "Conta em Foco",
    "1": "1º Salto (Saída Direta)",
    "2": "2º Salto (Cascata)",
    "3": "3º Salto",
  };

  function nodeMatchesFilter(node, filter, focusId) {
    if (!filter || filter.type === "all") return true;
    if (filter.type === "evidence") return filter.nodes.includes(node.account_id);
    if (filter.type === "account") return node.account_id === filter.value || node.account_id === focusId;
    if (filter.type === "inbound") return node.layer <= 0;
    if (filter.type === "hops") return node.layer >= 0;
    if (filter.type === "disputed") {
      return node.disputes_opened > 0 || node.disputes_received > 0 || node.account_id === focusId;
    }
    if (filter.type === "retained") {
      return node.cascade_retained > 0 || (node.account_id === focusId && node.retained_24h > 0);
    }
    if (filter.type === "focus_account") return node.account_id === focusId;
    if (filter.type === "tx") {
      return node.account_id === filter.src || node.account_id === filter.dst;
    }
    return true;
  }

  function edgeMatchesFilter(edge, filter) {
    if (!filter || filter.type === "all") return true;
    if (filter.type === "evidence") return (edge.tx_ids || []).some((id) => filter.transactions.includes(id));
    if (filter.type === "account") return edge.source === filter.value || edge.target === filter.value;
    if (filter.type === "inbound") return edge.hop_level < 0;
    if (filter.type === "hops") return edge.hop_level > 0;
    if (filter.type === "disputed") return edge.disputed_count > 0;
    if (filter.type === "retained") return edge.hop_level > 0;
    if (filter.type === "focus_account") return edge.hop_level === -1 || edge.hop_level === 1;
    if (filter.type === "tx") return (edge.tx_ids || []).includes(filter.value);
    return true;
  }

  function render(topology, opts = {}) {
    const {
      focusId,
      selectedNodeId = null,
      correlationFilter = null,
      groupCleanOrigins = true,
      dark = false,
      allowPivot = true,
    } = opts;

    const rawNodes = topology.nodes || [];
    const rawEdges = topology.edges || [];
    if (!rawNodes.length) {
      return `<div class="loading-box"><p>Sem vínculos transacionais nas últimas 24 horas.</p></div>`;
    }

    // Agrupamento inteligente opcional de origens sem contestação quando há > 6 remetentes
    const workingNodes = [];
    const groupedMap = new Map(); // nodeId -> syntheticGroupId

    [-2, -1].forEach((lyr) => {
      const inLayer = rawNodes.filter((n) => n.layer === lyr);
      const clean = inLayer.filter(
        (n) =>
          n.risk_kind === "origin" &&
          !n.disputes_opened &&
          !n.disputes_received &&
          n.account_id !== selectedNodeId
      );
      if (groupCleanOrigins && inLayer.length > 6 && clean.length >= 3) {
        const keep = inLayer.filter((n) => !clean.includes(n));
        workingNodes.push(...keep);
        const gId = `GRP:${lyr}`;
        const instCount = new Set(clean.map((c) => c.institution_code)).size;
        clean.forEach((c) => groupedMap.set(c.account_id, gId));
        workingNodes.push({
          account_id: gId,
          is_group: true,
          member_count: clean.length,
          member_ids: clean.map((c) => c.account_id),
          holder: `${clean.length} remetentes sem MED`,
          holder_type: "GRUPO",
          institution_code: `${instCount} inst.`,
          institution_name: `${instCount} instituições distintas`,
          age_days: Math.round(clean.reduce((a, b) => a + b.age_days, 0) / clean.length),
          layer: lyr,
          role_label: "Origens Agrupadas (clique 'Expandir' p/ ver todas)",
          risk_kind: "origin_group",
          inbound_24h: 0,
          outbound_24h: clean.reduce((a, b) => a + b.outbound_24h, 0),
          retained_24h: 0,
          cascade_received: 0,
          cascade_forwarded: 0,
          cascade_retained: 0,
          disputes_received: 0,
          disputes_opened: 0,
        });
      } else {
        workingNodes.push(...inLayer);
      }
    });

    rawNodes.filter((n) => n.layer >= 0).forEach((n) => workingNodes.push(n));

    // Reagrega arestas caso haja nó agrupado
    const edgeAgg = new Map();
    rawEdges.forEach((e) => {
      const s = groupedMap.get(e.source) || e.source;
      const t = groupedMap.get(e.target) || e.target;
      const key = `${s}->${t}`;
      if (!edgeAgg.has(key)) {
        edgeAgg.set(key, {
          ...e,
          source: s,
          target: t,
          tx_ids: [...(e.tx_ids || [])],
        });
      } else {
        const cur = edgeAgg.get(key);
        cur.total_amount = +(cur.total_amount + e.total_amount).toFixed(2);
        cur.tx_count += e.tx_count;
        cur.disputed_count += e.disputed_count;
        cur.tx_ids.push(...(e.tx_ids || []));
      }
    });
    const edges = [...edgeAgg.values()];

    // Colunas ativas ordenadas por camada
    const activeLayers = [...new Set(workingNodes.map((n) => n.layer))].sort((a, b) => a - b);
    const NODE_W = 204;
    const NODE_H = 74;
    const COL_GAP = 104;
    const ROW_GAP = 16;
    const PAD_X = 28;
    const PAD_TOP = 46;
    const PAD_BOT = 24;

    const byLayer = activeLayers.map((l) => workingNodes.filter((n) => n.layer === l));
    const maxRows = Math.max(...byLayer.map((arr) => arr.length), 1);
    const W = Math.max(820, PAD_X * 2 + activeLayers.length * NODE_W + (activeLayers.length - 1) * COL_GAP);
    const H = Math.max(330, PAD_TOP + maxRows * NODE_H + Math.max(0, maxRows - 1) * ROW_GAP + PAD_BOT);

    // Distribui colunas horizontalmente ocupando o palco de forma equilibrada
    const extraSpan = Math.max(0, W - (PAD_X * 2 + activeLayers.length * NODE_W));
    const effectiveGap = activeLayers.length > 1 ? extraSpan / (activeLayers.length - 1) : 0;

    const pos = new Map();
    activeLayers.forEach((lyr, cIdx) => {
      const list = byLayer[cIdx];
      const colH = list.length * NODE_H + Math.max(0, list.length - 1) * ROW_GAP;
      const startY = PAD_TOP + (H - PAD_TOP - PAD_BOT - colH) / 2;
      const x = activeLayers.length === 1 ? (W - NODE_W) / 2 : PAD_X + cIdx * (NODE_W + effectiveGap);
      list.forEach((n, rIdx) => {
        pos.set(n.account_id, {
          x,
          y: startY + rIdx * (NODE_H + ROW_GAP),
          colX: x,
        });
      });
    });

    const palette = dark
      ? {
          cardBg: "#162032",
          cardBorder: "#334155",
          textPrimary: "#f1f5f9",
          textSub: "#94a3b8",
          colHead: "#94a3b8",
          pillBg: "#0f172a",
        }
      : {
          cardBg: "#ffffff",
          cardBorder: "#cbd5e1",
          textPrimary: "#0f172a",
          textSub: "#475569",
          colHead: "#475569",
          pillBg: "#ffffff",
        };

    const svg = [
      `<svg class="viz-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Grafo de vínculos multi-salto da conta ${esc(focusId)}">`,
      `<defs>
        <marker id="arr-blue" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0,1 L9,5 L0,9 z" fill="#3b82f6"/></marker>
        <marker id="arr-red" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0,1 L9,5 L0,9 z" fill="#dc2626"/></marker>
        <marker id="arr-slate" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0,1 L9,5 L0,9 z" fill="#64748b"/></marker>
      </defs>`,
    ];

    // Cabeçalhos das camadas
    activeLayers.forEach((lyr, cIdx) => {
      const x = activeLayers.length === 1 ? (W - NODE_W) / 2 : PAD_X + cIdx * (NODE_W + effectiveGap);
      const title = LAYER_TITLES[String(lyr)] || `Salto ${lyr}`;
      svg.push(
        `<g transform="translate(${x}, 14)">
          <rect x="0" y="0" width="${NODE_W}" height="22" rx="4" fill="${lyr === 0 ? "#2563eb" : dark ? "#1e293b" : "#e2e8f0"}" opacity="${lyr === 0 ? "1" : "0.85"}"/>
          <text x="${NODE_W / 2}" y="14.5" text-anchor="middle" font-size="10.5" font-weight="700" fill="${lyr === 0 ? "#ffffff" : palette.colHead}">${esc(title)}</text>
        </g>`
      );
    });

    const nodeById = Object.fromEntries(workingNodes.map((n) => [n.account_id, n]));

    // Arestas Bezier com rótulos limpos
    edges.forEach((e) => {
      const pA = pos.get(e.source);
      const pB = pos.get(e.target);
      if (!pA || !pB) return;
      const dstNode = nodeById[e.target];
      const isRiskEdge =
        e.disputed_count > 0 ||
        (e.hop_level > 0 && dstNode && dstNode.age_days < 30) ||
        (nodeById[e.source]?.risk_kind === "suspicious_origin");
      const isEstablishedOut = e.hop_level > 0 && dstNode && dstNode.age_days >= 90;

      const stroke = isRiskEdge ? "#dc2626" : isEstablishedOut ? "#64748b" : "#3b82f6";
      const marker = isRiskEdge ? "url(#arr-red)" : isEstablishedOut ? "url(#arr-slate)" : "url(#arr-blue)";
      const width = Math.min(5.2, Math.max(1.6, Math.log10(Math.max(50, e.total_amount)) * 1.1));

      const x0 = pA.x + NODE_W;
      const y0 = pA.y + NODE_H / 2;
      const x1 = pB.x - 4;
      const y1 = pB.y + NODE_H / 2;
      const mx = (x0 + x1) / 2;

      const matched = edgeMatchesFilter(e, correlationFilter);
      const cls = `g-edge ${correlationFilter ? (matched ? "highlighted" : "dimmed") : ""}`;
      const labelText = `${BRL.format(e.total_amount)}${e.tx_count > 1 ? ` (${e.tx_count}x)` : ""}`;
      const pillW = Math.max(66, labelText.length * 6.3 + 12);
      const ly = (y0 + y1) / 2;

      const clickAttr =
        e.tx_ids && e.tx_ids.length === 1 && !e.source.startsWith("GRP:")
          ? `data-tx-select="${esc(e.tx_ids[0])}"`
          : !e.target.startsWith("GRP:")
          ? `data-node-select="${esc(e.target === focusId ? e.source : e.target)}"`
          : `data-expand-origins="1"`;

      svg.push(
        `<g class="${cls}" ${clickAttr}>
          <title>${esc(`${e.source} → ${e.target}: ${BRL_FULL.format(e.total_amount)} (${e.tx_count} transferência(s))`)}</title>
          <path class="edge-line" d="M${x0},${y0} C${mx},${y0} ${mx},${y1} ${x1},${y1}" fill="none" stroke="${stroke}" stroke-width="${width.toFixed(1)}" stroke-opacity="0.72" marker-end="${marker}"/>
          <rect x="${(mx - pillW / 2).toFixed(1)}" y="${(ly - 9).toFixed(1)}" width="${pillW.toFixed(1)}" height="17" rx="4" fill="${palette.pillBg}" stroke="${stroke}" stroke-width="0.9" opacity="0.95"/>
          <text x="${mx.toFixed(1)}" y="${(ly + 3).toFixed(1)}" text-anchor="middle" font-family="IBM Plex Mono, monospace" font-size="10" font-weight="600" fill="${stroke}">${esc(labelText)}</text>
        </g>`
      );
    });

    // Nós enriquecidos (Cartões Forenses)
    workingNodes.forEach((n) => {
      const p = pos.get(n.account_id);
      const isSelected = n.account_id === selectedNodeId;
      const isFocus = n.account_id === focusId;
      const matched = n.is_group
        ? !correlationFilter || correlationFilter.type === "inbound" || correlationFilter.type === "all"
        : nodeMatchesFilter(n, correlationFilter, focusId);

      let accent = "#3b82f6";
      if (n.risk_kind === "focus_high" || n.risk_kind === "mule_recent" || n.risk_kind === "victim_disputed" || n.risk_kind === "suspicious_origin") {
        accent = "#dc2626";
      } else if (n.risk_kind === "focus_mid" || n.risk_kind === "mule_mid") {
        accent = "#d97706";
      } else if (n.risk_kind === "established" || n.risk_kind === "origin_group") {
        accent = "#64748b";
      } else if (n.risk_kind === "focus_low") {
        accent = "#059669";
      }

      const borderCol = isSelected ? "#2563eb" : isFocus ? accent : palette.cardBorder;
      const strokeW = isSelected || isFocus ? 2.3 : 1.1;
      const cls = `g-node ${correlationFilter ? (matched ? "highlighted" : "dimmed") : ""}`;

      // Badge superior direito (Idade ou MED)
      let topBadge = `${n.age_days}d`;
      let badgeBg = n.age_days < 30 ? "#fee2e2" : dark ? "#1e293b" : "#f1f5f9";
      let badgeFg = n.age_days < 30 ? "#dc2626" : palette.textSub;
      if (n.disputes_opened > 0) {
        topBadge = "⚑ MED";
        badgeBg = "#fee2e2";
        badgeFg = "#dc2626";
      } else if (n.disputes_received > 0) {
        topBadge = `${n.disputes_received} MED`;
        badgeBg = "#fee2e2";
        badgeFg = "#dc2626";
      } else if (n.is_group) {
        topBadge = "Expandir";
        badgeBg = dark ? "#1e3a8a" : "#dbeafe";
        badgeFg = "#2563eb";
      }

      // Barra inferior de retenção vs repasse (para conta foco e saltos de saída)
      let bottomBar = "";
      if (n.layer >= 0 && (n.cascade_received > 0 || (isFocus && n.inbound_24h > 0))) {
        const base = isFocus ? n.inbound_24h : n.cascade_received;
        const ret = isFocus ? n.retained_24h : n.cascade_retained;
        const retPct = base > 0 ? Math.min(100, Math.round((100 * ret) / base)) : 0;
        const fwdPct = 100 - retPct;
        const barW = NODE_W - 22;
        bottomBar = `
          <rect x="12" y="53" width="${barW}" height="5" rx="2.5" fill="${dark ? "#0f172a" : "#e2e8f0"}"/>
          <rect x="12" y="53" width="${((barW * retPct) / 100).toFixed(1)}" height="5" rx="2.5" fill="#10b981"/>
          <rect x="${(12 + (barW * retPct) / 100).toFixed(1)}" y="53" width="${((barW * fwdPct) / 100).toFixed(1)}" height="5" rx="2.5" fill="${n.age_days >= 90 && !isFocus ? "#64748b" : "#ef4444"}"/>
          <text x="12" y="68" font-family="IBM Plex Mono, monospace" font-size="9.5" fill="${ret > 0 ? "#059669" : palette.textSub}">
            ${ret > 0 ? `Retém ${BRL.format(ret)} (${retPct}%)` : `Repassou 100%`}
          </text>`;
      } else {
        const subMetric = n.is_group
          ? `Total enviado: ${BRL.format(n.outbound_24h)}`
          : `${n.institution_name}`;
        bottomBar = `<text x="12" y="64" font-size="10" fill="${palette.textSub}">${esc(subMetric.slice(0, 28))}</text>`;
      }

      const holderLine = n.is_group
        ? `${n.institution_name}`
        : `${n.holder} · ${n.holder_type} (${n.institution_code})`;

      const dataAttr = n.is_group
        ? `data-expand-origins="1"`
        : `data-node-select="${esc(n.account_id)}" data-node-dblpivot="${esc(n.account_id)}"`;

      svg.push(
        `<g class="${cls}" transform="translate(${p.x.toFixed(1)}, ${p.y.toFixed(1)})" ${dataAttr}>
          <title>${esc(`${n.account_id} · ${n.holder} (${n.institution_name}) — ${n.role_label}.${n.is_group ? "" : " Clique direito para abrir o grafo."}`)}</title>
          <rect class="node-card" x="0" y="0" width="${NODE_W}" height="${NODE_H}" rx="7" fill="${palette.cardBg}" stroke="${borderCol}" stroke-width="${strokeW}"/>
          <rect x="0" y="0" width="5" height="${NODE_H}" rx="2.5" fill="${accent}"/>
          <text x="12" y="19" font-family="IBM Plex Mono, monospace" font-size="12" font-weight="700" fill="${palette.textPrimary}">${esc(n.is_group ? `${n.member_count} Origens` : n.account_id)}</text>
          <rect x="${NODE_W - 58}" y="6" width="50" height="16" rx="3.5" fill="${badgeBg}"/>
          <text x="${NODE_W - 33}" y="17" text-anchor="middle" font-family="IBM Plex Mono, monospace" font-size="9.5" font-weight="700" fill="${badgeFg}">${esc(topBadge)}</text>
          <text x="12" y="36" font-size="11" fill="${palette.textSub}">${esc(holderLine.slice(0, 27))}</text>
          ${bottomBar}
        </g>`
      );
    });

    svg.push("</svg>");
    return svg.join("");
  }

  window.SafeOneGraph = { render };
})();
