/* ==========================================================================
   Linha do Tempo Forense Sincronizada (Cinemática Minuto a Minuto)
   Plota 3 raias coordenadas:
     1. Entradas (Fan-In)
     2. Saltos de Saída (1º e 2º Salto + marcador de Dwell Time Δt)
     3. Abertura de Contestações MED (mostrando reação tardia da vítima)
   ========================================================================== */
(function () {
  "use strict";

  const BRL = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
  const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  function eventMatches(ev, filter) {
    if (!filter || filter.type === "all") return true;
    if (filter.type === "inbound") return ev.lane === "inbound";
    if (filter.type === "hops") return ev.lane === "hop1" || ev.lane === "hop2";
    if (filter.type === "disputed") return ev.disputed || ev.lane === "disputes";
    if (filter.type === "retained") return ev.lane === "hop1" || ev.lane === "hop2";
    if (filter.type === "account") return ev.src === filter.value || ev.dst === filter.value;
    if (filter.type === "tx") return ev.event_id === filter.value || ev.tx_ref === filter.value;
    return true;
  }

  function render(timeline, opts = {}) {
    const { correlationFilter = null, dark = false } = opts;
    const events = timeline?.events || [];
    if (!events.length) {
      return `<div class="small muted">Sem eventos cronológicos registrados na janela de 24 horas.</div>`;
    }

    const nowMs = Date.parse(timeline.window_now);
    const times = events.map((e) => Date.parse(e.at));
    const minMs = Math.min(...times);
    const maxMs = Math.max(nowMs, ...times);
    const spanMs = Math.max(10 * 60 * 1000, maxMs - minMs);

    const W = 1000;
    const H = 134;
    const LEFT = 152;
    const RIGHT = 28;
    const plotW = W - LEFT - RIGHT;

    const xOf = (isoStr) => {
      const t = Date.parse(isoStr);
      return LEFT + ((t - minMs) / spanMs) * plotW;
    };

    const lanes = [
      { key: "inbound", y: 30, label: "1. Entradas (Fan-In)", color: "#3b82f6" },
      { key: "out", y: 66, label: "2. Saltos de Saída", color: "#ef4444" },
      { key: "disputes", y: 102, label: "3. Contestações MED", color: "#dc2626" },
    ];

    const axisCol = dark ? "#334155" : "#e2e8f0";
    const textCol = dark ? "#cbd5e1" : "#334155";
    const mutedCol = dark ? "#94a3b8" : "#64748b";

    const maxAmt = Math.max(...events.map((e) => e.amount || 1), 1);

    const out = [
      `<svg class="viz-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Linha do tempo forense minuto a minuto">`,
    ];

    // Faixa de destaque do Dwell Time (entre última entrada e primeira saída)
    const dh = timeline.dwell_highlight;
    if (dh?.last_in_at && dh?.first_out_at && dh.min_lag_minutes !== null && dh.min_lag_minutes >= 0) {
      const xIn = xOf(dh.last_in_at);
      const xOut = xOf(dh.first_out_at);
      if (xOut >= xIn && xOut <= W - RIGHT) {
        const bw = Math.max(4, xOut - xIn);
        out.push(
          `<rect x="${xIn.toFixed(1)}" y="16" width="${bw.toFixed(1)}" height="64" rx="3" fill="#f59e0b" fill-opacity="${dark ? "0.18" : "0.15"}" stroke="#d97706" stroke-dasharray="3,2" stroke-width="0.9"/>`,
          `<text x="${((xIn + xOut) / 2).toFixed(1)}" y="12" text-anchor="middle" font-family="IBM Plex Mono, monospace" font-size="9.5" font-weight="700" fill="#d97706">Dwell mín: ${dh.min_lag_minutes} min</text>`
        );
      }
    }

    // Raias horizontais
    lanes.forEach((ln) => {
      out.push(
        `<text x="6" y="${ln.y + 4}" font-size="11" font-weight="600" fill="${textCol}">${esc(ln.label)}</text>`,
        `<line x1="${LEFT}" y1="${ln.y}" x2="${W - RIGHT}" y2="${ln.y}" stroke="${axisCol}" stroke-width="1.2"/>`
      );
    });

    // Marcas de tempo no eixo inferior
    const ticks = 5;
    for (let i = 0; i <= ticks; i++) {
      const frac = i / ticks;
      const tx = LEFT + frac * plotW;
      const tMs = minMs + frac * spanMs;
      const minsAgo = Math.max(0, Math.round((nowMs - tMs) / 60000));
      const lbl = minsAgo === 0 ? "Agora" : minsAgo >= 120 ? `-${Math.round(minsAgo / 60)}h` : `-${minsAgo} min`;
      out.push(
        `<line x1="${tx.toFixed(1)}" y1="18" x2="${tx.toFixed(1)}" y2="112" stroke="${axisCol}" stroke-width="0.7" stroke-dasharray="2,3"/>`,
        `<text x="${tx.toFixed(1)}" y="127" text-anchor="middle" font-family="IBM Plex Mono, monospace" font-size="9.5" fill="${mutedCol}">${lbl}</text>`
      );
    }

    // Marcadores de eventos
    events.forEach((ev) => {
      const cx = xOf(ev.at);
      const cy = ev.lane === "inbound" ? 30 : ev.lane === "disputes" ? 102 : 66;
      const r = Math.max(4.5, Math.min(9.5, 4 + Math.sqrt((ev.amount || 0) / maxAmt) * 5.5));
      const isDim = correlationFilter && !eventMatches(ev, correlationFilter);
      const txId = ev.tx_ref || ev.event_id;

      let shape = "";
      if (ev.lane === "disputes") {
        shape = `<polygon points="${cx},${cy - 7} ${cx + 7},${cy} ${cx},${cy + 7} ${cx - 7},${cy}" fill="#dc2626" stroke="#ffffff" stroke-width="1.2"/>`;
      } else if (ev.lane === "hop2") {
        shape = `<circle cx="${cx.toFixed(1)}" cy="${cy}" r="${r.toFixed(1)}" fill="#f59e0b" stroke="#dc2626" stroke-width="1.6"/>`;
      } else if (ev.lane === "hop1") {
        shape = `<circle cx="${cx.toFixed(1)}" cy="${cy}" r="${r.toFixed(1)}" fill="#ef4444" stroke="#ffffff" stroke-width="1.2"/>`;
      } else {
        const col = ev.disputed ? "#dc2626" : "#3b82f6";
        shape = `<circle cx="${cx.toFixed(1)}" cy="${cy}" r="${r.toFixed(1)}" fill="${col}" fill-opacity="0.88" stroke="#ffffff" stroke-width="1.1"/>`;
      }

      out.push(
        `<g class="tl-marker ${isDim ? "dimmed" : ""}" data-tx-select="${esc(txId)}" data-node-select="${esc(ev.lane === "inbound" ? ev.src : ev.dst)}">
          <title>${esc(`[Há ${ev.minutes_ago} min] ${ev.label} — ${ev.sub || ""}`)}</title>
          ${shape}
        </g>`
      );
    });

    out.push("</svg>");
    return out.join("");
  }

  window.SafeOneTimeline = { render };
})();
