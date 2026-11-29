(function () {
  "use strict";
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const NUM = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 });
  const BRL = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
  const scoreTone = (score) => score >= 85 ? "critical" : score >= 60 ? "warning" : "safe";
  const state = { overview: null, dirData: null, dirFilter: "all", recentVisited: [], workspaces: {}, tab: "queue", current: null, selected: null, ws: null, request: 0, searchRequest: 0, view: null };
  async function api(path, opts = {}) {
    const response = await fetch(path, { headers: { "Content-Type": "application/json" }, ...opts });
    const data = await response.json();
    if (!response.ok) throw new Error(data.detail || "Falha ao carregar dados");
    return data;
  }
  function renderQueue() {
    const cases = state.overview?.cases || [];
    if (!cases.length) {
      $("#case-queue-list").innerHTML = `<div class="small muted">Nenhum alerta acima do limiar.</div>`;
    } else {
      $("#case-queue-list").innerHTML = cases
        .map((c) => {
          const tone = scoreTone(c.score);
          const isCur = c.account_id === state.current;
          const stText =
            c.decision_status === "aprovado"
              ? `✓ Aprovado (${esc(c.decided_by)})`
              : c.decision_status === "rejeitado"
              ? `✕ Rejeitado (${esc(c.decided_by)})`
              : "● Aguardando decisão";
          return `
          <button type="button" class="qcase-card sev-${tone} ${isCur ? "active" : ""}" data-open-account="${esc(c.account_id)}">
            <div class="qcase-top">
              <span class="qcase-id">${esc(c.case_id)} · ${esc(c.account_id)}</span>
              <span class="score-pill ${tone}">Score ${NUM.format(c.score)}</span>
            </div>
            <div class="qcase-holder">${esc(c.holder)} (${esc(c.holder_type)})</div>
            <div class="qcase-sub">${esc(c.institution_name)} · conta de ${c.age_days} dias</div>
            <div class="qcase-metrics">
              <span class="mini-tag">Repasse ${NUM.format(c.pass_through_pct)}%</span>
              ${c.min_lag_minutes !== null ? `<span class="mini-tag">Dwell ${c.min_lag_minutes}m</span>` : ""}
              ${c.disputes_count ? `<span class="mini-tag tag-disp">⚑ ${c.disputes_count} MED</span>` : ""}
            </div>
            <div class="qcase-status">
              <span>${esc(c.typology.label)}</span>
              <strong>${stText}</strong>
            </div>
          </button>`;
        })
        .join("");
    }

    // Contas extras inspecionadas na sessão (fora dos casos da fila)
    const queueIds = new Set(cases.map((x) => x.account_id));
    const extras = state.recentVisited.filter((aid) => !queueIds.has(aid));
    const wrap = $("#recent-investigations-wrap");
    if (!extras.length) {
      wrap.hidden = true;
    } else {
      wrap.hidden = false;
      $("#recent-investigations-list").innerHTML = extras
        .slice(0, 6)
        .map((aid) => {
          const ws = state.workspaces[aid];
          const sc = ws ? NUM.format(ws.calculated_metrics.score) : "—";
          const holder = ws ? ws.concrete_facts.account.holder : "";
          return `<button type="button" class="shortcut-chip ${aid === state.current ? "chip-critical" : ""}" data-open-account="${esc(aid)}">
            <span class="mono">${esc(aid)}</span>
            <small>${esc(holder)} · Score ${sc}</small>
          </button>`;
        })
        .join("");
    }
  }

  function renderDirectory() {
    if (!state.dirData) return;
    $("#dir-meta").textContent = `Exibindo ${state.dirData.accounts.length} de ${state.dirData.matched_count} contas correspondentes`;
    $("#dir-results").innerHTML = state.dirData.accounts
      .map((a) => {
        const badges = [];
        if (a.is_suspicious_case) badges.push(`<span class="mini-tag tag-disp">CASO</span>`);
        else if (a.is_downstream_hop && a.age_days < 30) badges.push(`<span class="mini-tag tag-disp">SALTO</span>`);
        if (a.disputes_received > 0) badges.push(`<span class="mini-tag tag-disp">${a.disputes_received} MED</span>`);
        if (a.disputes_opened > 0) badges.push(`<span class="mini-tag">Vítima MED</span>`);
        if (a.holder_type === "PJ") badges.push(`<span class="mini-tag">PJ</span>`);
        return `
        <button type="button" class="dir-item ${a.account_id === state.current ? "active" : ""}" data-open-account="${esc(a.account_id)}">
          <div class="dir-item-row1">
            <span class="mono" style="font-weight:700;font-size:12px">${esc(a.account_id)} · ${esc(a.holder)}</span>
            <span>${badges.join(" ")}</span>
          </div>
          <div class="dir-item-row2">
            <span>${esc(a.institution_name)} · ${a.age_days}d</span>
            <span class="mono">${a.inbound_24h > 0 ? `Entrou ${BRL.format(a.inbound_24h)}` : "Sem entrada 24h"}</span>
          </div>
        </button>`;
      })
      .join("");
  }

  function renderList() { renderQueue(); renderDirectory(); }
  function renderGraph() {
    if (!state.ws) return;
    $("#graph-canvas").classList.remove("graph-empty");
    $("#graph-canvas").innerHTML = window.SafeOneGraph.render(state.ws.topology, {
      focusId: state.current, selectedNodeId: state.selected, correlationFilter: state.graphFilter || null,
      groupCleanOrigins: $("#group-origins").checked,
      allowPivot: false,
      dark: document.documentElement.getAttribute("data-theme") === "dark",
    });
    const svg = $("#graph-canvas .viz-svg");
    if (svg) {
      const initial = svg.getAttribute("viewBox").split(/\s+/).map(Number);
      if (!state.view) {
        const [x, y, width, height] = initial;
        const scale = 1.2;
        state.view = { initial, box: [x - width * (scale - 1) / 2, y - height * (scale - 1) / 2, width * scale, height * scale] };
      }
      svg.setAttribute("viewBox", state.view.box.join(" "));
    }
  }
  let focusTimer = null;
  function focusGraphNode(id, { zoom = false } = {}) {
    const svg = $("#graph-canvas .viz-svg");
    const node = [...document.querySelectorAll("#graph-canvas .g-node[data-node-select]")].find((element) => element.dataset.nodeSelect === id);
    if (!svg || !node || !state.view) return;
    const box = state.view.box;
    if (zoom) {
      const targetWidth = Math.min(box[2], state.view.initial[2] * 0.9);
      const factor = targetWidth / box[2];
      box[2] *= factor;
      box[3] *= factor;
      svg.setAttribute("viewBox", box.join(" "));
    }
    const svgMatrix = svg.getScreenCTM(), nodeMatrix = node.getScreenCTM();
    if (!svgMatrix || !nodeMatrix) return;
    const bounds = node.getBBox();
    const inverse = svgMatrix.inverse();
    const center = new DOMPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2).matrixTransform(inverse.multiply(nodeMatrix));
    const canvasBounds = svg.getBoundingClientRect();
    const inspectorBounds = $("#context-inspector").getBoundingClientRect();
    const visibleRight = inspectorBounds.left > canvasBounds.left && inspectorBounds.left < canvasBounds.right ? inspectorBounds.left : canvasBounds.right;
    const visibleCenter = new DOMPoint((canvasBounds.left + visibleRight) / 2, (canvasBounds.top + canvasBounds.bottom) / 2).matrixTransform(inverse);
    box[0] += center.x - visibleCenter.x;
    box[1] += center.y - visibleCenter.y;
    svg.setAttribute("viewBox", box.join(" "));
  }
  async function openAccount(id, { fitGraph = false } = {}) {
    if (!/^ACC-\d{3,6}$/.test(id)) return;
    const request = ++state.request;
    ++inspectRequest;
    inspected = null;
    $("#graph-canvas").classList.add("graph-empty");
    $("#graph-canvas").textContent = "Carregando grafo…";
    try {
      const ws = await api(`/api/accounts/${encodeURIComponent(id)}/workspace`);
      if (request !== state.request) return;
      state.ws = ws; state.current = id; state.selected = null; state.graphFilter = null;
      if (fitGraph) state.view = null;
      state.workspaces[id] = ws; state.recentVisited = [id, ...state.recentVisited.filter((x) => x !== id)];
      history.replaceState(null, "", `#${encodeURIComponent(id)}`);
      $("#back-to-workbench").href = `/#${encodeURIComponent(id)}`;
      const account = ws.concrete_facts.account;
      const metrics = ws.calculated_metrics;
      const caseInfo = state.overview?.cases.find((item) => item.account_id === id);
      $("#graph-score").innerHTML = `<span class="score-pill ${scoreTone(metrics.score)}">Score ${number(metrics.score)}</span>`;
      $("#graph-account").textContent = `${caseInfo ? `${caseInfo.case_id} · ` : ""}${id} · ${account.holder} (${account.holder_type}) · ${account.institution_name} · ${number(account.age_days)} dias`;
      renderList(); renderGraph();
      timelineSelected = null;
      renderTimeline();
      if (!$("#context-inspector").hidden && !$(".graph-layout").classList.contains("context-rail-closed")) inspectAccount(id);
    } catch (err) { if (request === state.request) $("#graph-canvas").textContent = err.message; }
  }
  let inspected = null;
  let lastInspected = null;
  let inspectRequest = 0;
  let contextTab = "financeiro";
  let contextMode = null;
  let timelineSelected = null;
  let ledgerFilter = "all";
  let activeSignal = null;
  const inspector = $("#context-inspector");
  const number = (v) => v == null ? "A confirmar" : NUM.format(v);
  const money = (v) => v == null ? "A confirmar" : BRL.format(v);
  const minutes = (v) => v == null ? "A confirmar" : `${number(v)} min`;
  const row = (name, value) => `<tr><th scope="row">${esc(name)}</th><td>${esc(value)}</td></tr>`;
  const table = (rows) => `<table class="context-table"><tbody>${rows.join("")}</tbody></table>`;
  const section = (title, content, calculated = false) => `<div class="ep-box ${calculated ? "ep-calc context-calculated" : "ep-fact context-facts"}"><div class="ep-head"><span class="epistemic-badge ${calculated ? "epistemic-calc" : "epistemic-fact"}">${calculated ? "ƒ" : "■"} ${esc(title)}</span></div><div class="context-section-content">${content}</div></div>`;
  async function inspectAccount(id) {
    const request = ++inspectRequest;
    lastInspected = { graph: state.current, account: id };
    actionHoverFilter = null;
    inspected = null;
    timelineSelected = null;
    state.selected = id; state.graphFilter = null; activeSignal = null; contextMode = null;
    const layout = $(".graph-layout");
    if (inspector.hidden) {
      layout.classList.add("inspector-open", "context-rail-closed");
      inspector.hidden = false;
      void layout.offsetWidth;
    }
    layout.classList.remove("context-rail-closed");
    $("#context-close").setAttribute("aria-expanded", "true");
    $("#context-close").setAttribute("aria-label", "Fechar inspetor");
    $("#context-close").title = "Fechar inspetor";
    $("#context-close").textContent = "›";
    layout.classList.add("inspector-open");
    $("#context-identity").textContent = `Carregando ${id}…`;
    $("#context-body").textContent = "Carregando dados da conta…";
    renderGraph();
    focusGraphNode(id, { zoom: true });
    clearTimeout(focusTimer);
    focusTimer = setTimeout(() => {
      if (state.selected === id && !layout.classList.contains("context-rail-closed")) focusGraphNode(id);
      focusTimer = null;
    }, 650);
    try {
      const ws = await api(`/api/accounts/${encodeURIComponent(id)}/workspace`);
      if (request !== inspectRequest) return;
      state.workspaces[id] = ws; inspected = ws;
      if (!state.selectedActionsByAcc[id]) state.selectedActionsByAcc[id] = new Set(ws.decision_desk.proposed_actions.filter((action) => action.default_selected).map((action) => action.action_id));
      renderContext();
      renderTimeline();
    } catch (err) {
      if (request === inspectRequest) { inspected = null; $("#context-body").textContent = `Não foi possível carregar a conta: ${err.message}`; }
    }
  }
  function renderContext() {
    if (!inspected) return;
    $("#context-body").classList.toggle("ledger-expanded", contextTab === "razao" && contextMode !== "statement");
    const facts = inspected.concrete_facts, a = facts.account, led = facts.ledger_summary_24h;
    const c = inspected.calculated_metrics, d = c.dwell_time, dist = c.inflow_distribution, cascade = c.cascade_recovery;
    const netWindow = led.inbound_total - led.outbound_total;
    $("#context-identity").innerHTML = `<div class="context-name"><h2>${esc(a.holder)}</h2><span class="score-pill ${scoreTone(c.score)}">Score ${number(c.score)}/100</span></div><div class="context-meta"><span class="insp-acc-id">${esc(a.account_id)}</span> · ${esc(a.holder_type)} · ${esc(a.institution_name)}</div><div class="context-indicators"><span class="mini-tag">${number(a.age_days)} dias</span>${led.direct_disputes_count ? `<span class="mini-tag tag-disp">⚑ ${number(led.direct_disputes_count)} MED</span>` : ""}<span class="mini-tag">Repasse ${number(c.pass_through.percent)}%</span>${d.min_lag_minutes !== null ? `<span class="mini-tag">Dwell ${number(d.min_lag_minutes)}m</span>` : ""}</div><p class="context-hypothesis"><strong>Hipótese investigativa:</strong> ${esc(c.typology.label)}</p>`;
    document.querySelectorAll("[data-context-tab]").forEach((b) => { const active = b.dataset.contextTab === contextTab; b.setAttribute("aria-selected", String(active)); b.classList.toggle("active", active); });
    const pct = (v) => v == null ? "A confirmar" : `${number(v)}%`;
    let html = "";
    if (contextMode === "statement") {
      const transactions = facts.transactions.filter((t) => t.src_account_id === a.account_id || t.dst_account_id === a.account_id);
      html = `<h3>Extrato da cadeia disponível</h3><p class="context-note">Movimentações da janela investigada. Selecione uma transferência para destacá-la no grafo.</p>${transactions.length ? transactions.map((t) => `<button class="context-signal" data-context-tx="${esc(t.tx_id)}"><span class="context-signal-head"><span>${esc(t.src_account_id)} → ${esc(t.dst_account_id)}</span><span>${esc(money(t.amount))}</span></span><p>${esc(new Date(t.at).toLocaleString("pt-BR"))} · ${esc(t.tx_id)}</p></button>`).join("") : '<p>Não há transferências disponíveis na janela.</p>'}`;
    } else if (contextTab === "decisao") {
      $("#context-body").innerHTML = '<div id="decision-section"></div>';
      renderDecisionSection();
      return;
    } else if (contextTab === "razao") {
      renderLedger();
      return;
    } else if (contextTab === "financeiro") {
      html = `<div class="ep-box ep-fact context-facts"><div class="ep-head"><span class="epistemic-badge epistemic-fact">■ Dados Concretos</span></div>` + table([row("Créditos brutos", money(led.inbound_total)), row("Débitos brutos", money(led.outbound_total)), row("Saldo líquido na janela", money(netWindow), "Diferença na janela de 24h; não é saldo disponível."), row("Transferências recebidas", number(led.inbound_tx_count)), row("Transferências enviadas", number(led.outbound_tx_count)), row("Instituições de origem", number(dist.distinct_institutions)), row("Histórico prévio (30 dias)", money(facts.prior_history_30d.inbound_total), "Total de créditos anteriores na janela histórica.")]) + `</div><div class="ep-box ep-calc context-calculated"><div class="ep-head"><span class="epistemic-badge epistemic-calc">ƒ Dados Calculados</span></div>` + table([row("Taxa de repasse", pct(c.pass_through.percent), c.pass_through.formula), row("Permanência média (FIFO)", minutes(d.fifo_avg_minutes), d.formula), row("Latência mínima", minutes(d.min_lag_minutes), d.formula), row("Dispersão das entradas (CV)", pct(dist.cv_percent), dist.formula), row("Janela de rajada", minutes(d.burst_duration_minutes), "Intervalo entre a primeira e a última entrada na janela."), row("Volume contestado", led.inbound_total > 0 ? pct(100 * led.direct_disputes_total / led.inbound_total) : "A confirmar", "Valor das contestações diretas dividido pelos créditos de 24 horas; períodos podem não coincidir.")]) + `</div>`;
    } else if (contextTab === "risco") {
      const alternatives = inspected.forensic_questions.filter((q) => q.tone === "safe" && q.pre_answer);
      const signalRows = c.signals.map((sig) => `<tr class="context-risk-row ${activeSignal === sig.name ? "active" : ""}" data-context-signal="${esc(sig.name)}"><th scope="row"><button type="button" class="context-signal-link">${esc(sig.label)}</button><div class="context-note">${esc(sig.evidence)}</div></th><td>${number(sig.points_contribution)} / ${number(sig.max_points)} pts</td></tr>`).join("");
      html = section(`Decomposição do score · ${number(c.score)}/100`, `<p class="context-note context-section-text">Selecione um sinal para destacar as evidências disponíveis no grafo.</p><table class="context-table"><tbody>${signalRows}</tbody></table>`) + section("Hipóteses alternativas legítimas", alternatives.length ? alternatives.map((q) => `<p class="context-section-text">${esc(q.pre_answer)}</p>`).join("") : '<p class="context-note context-section-text">Nenhuma hipótese alternativa identificada nos dados disponíveis. Requer análise.</p>');
    } else {
      const center = cascade.layers.find((l) => l.hop === 0 && l.account_id === a.account_id);
      const estimate = center && center.eligible_med_block ? center.retained_amount : null;
      html = renderCascadeMap(inspected) + section("MED", table([row("Contestações diretas", number(led.direct_disputes_count)), row("Valor contestado", money(led.direct_disputes_total)), row("Saldo líquido na janela", money(netWindow)), row("Saldo disponível", "A confirmar"), row("Potencial na conta (estimativa)", money(estimate), "Estimativa do modelo para a conta; depende de saldo e análise."), row("Potencial na rede (estimativa)", money(cascade.med2_cascade_amount), "Estimativa do modelo sobre a cadeia, não uma recuperação confirmada."), row("Efetivamente recuperável", "A confirmar"), row("Valor bloqueado", "A confirmar"), row("Valor devolvido", "A confirmar")]) + `<p class="context-note context-section-text">Estimativas dependem da análise das transações e de saldo disponível. Registros de simulação não comprovam bloqueio ou devolução.</p>`);
      highlightRetention(cascade);
    }
    $("#context-body").innerHTML = `<div class="inspector-card">${html}</div>`;
  }
  state.selectedActionsByAcc = {};
  state.draftNotesByAcc = {};
  const analystStore = {
    get: () => { try { return localStorage.getItem("safeone.analyst_name") || ""; } catch (_) { return ""; } },
    set: (value) => { try { localStorage.setItem("safeone.analyst_name", value); } catch (_) {} },
  };
  const fmtTime = (value) => value ? new Date(value).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }) : "—";
  function renderCascadeMap(ws) {
    const casc = ws.calculated_metrics.cascade_recovery;
    const totalIn = ws.concrete_facts.ledger_summary_24h.inbound_total || 1;
    const segs = casc.layers
      .filter((l) => l.retained_amount > 0)
      .map((l) => {
        const pct = Math.min(100, (100 * l.retained_amount) / totalIn);
        const col = !l.eligible_med_block
          ? "#64748b"
          : l.hop === 0
          ? "#10b981"
          : l.hop === 1
          ? "#059669"
          : "#047857";
        return `<div class="cbar-seg" style="width:${pct.toFixed(1)}%;background:${col}" title="${esc(`${l.account_id} (${l.layer_label.replace(/ \(MED 1\.0\)/g, "")}): ${BRL.format(l.retained_amount)} (${l.share_of_inflow_pct}%)`)}"></div>`;
      })
      .join("");

    if (!casc.layers.length) return "";
    const retained = casc.layers.filter((layer) => layer.retained_amount > 0);
    const values = [row("Potencial estimado na rede", `${money(casc.med2_cascade_amount)} (${number(casc.med2_share_pct)}%)`), ...retained.map((layer) => row(`${layer.account_id} · ${layer.layer_label.replace(/ \(MED 1\.0\)/g, "")} · ${number(layer.age_days)}d`, money(layer.retained_amount)))];
    return section("Estimativa de retenção na cadeia", `<div class="context-map-bar"><div class="cascade-bar-track">${segs}</div></div>${table(values)}`, true);

  }
  function renderDecisionSection() {
    const ws = inspected;
    const sec = $("#decision-section");
    if (!ws || !sec) return;

    const desk = ws.decision_desk;
    const summary = ws.calculated_metrics.typology.summary;
    const shortSummaries = {
      "Nó intermediário/final abastecido por recursos provenientes de conta com alerta de fraude.": "Conta intermediária/final recebeu de conta com alerta de fraude.",
      "Arrecadação multi-instituição seguida de repasse rápido para contas recém-abertas em cascata.": "Entradas de vários bancos e repasse rápido a contas novas em cascata.",
      "Score acima do limiar por conta recente e repasse, porém com cotas idênticas, destino antigo e zero contestações.": "Score alto por conta recente e repasse; cotas iguais, destino antigo e sem contestações.",
      "Recebimento pulverizado compatível com histórico de 30 dias e maturidade cadastral.": "Entradas pulverizadas compatíveis com histórico e idade da conta.",
      "Combinação parcial de sinais acima do limiar; requer confirmação com origem.": "Sinais acima do limiar; confirmar origem.",
      "Sem combinação suficiente de sinais para abertura automática de caso.": "Sinais insuficientes para abertura automática de caso.",
    };
    const selSet = state.selectedActionsByAcc[ws.account_id] || new Set();

    // Cálculo dinâmico do impacto das ações marcadas pelo analista
    const selectedPreserved = desk.proposed_actions
      .filter((a) => selSet.has(a.action_id) && a.type === "bloquear_conta")
      .reduce((acc, a) => acc + (a.estimated_preserved || 0), 0);
    const selectedReturns = desk.proposed_actions
      .filter((a) => selSet.has(a.action_id) && a.type !== "bloquear_conta")
      .reduce((acc, a) => acc + (a.amount || 0), 0);

    const savedDecision = desk.decision;

    let bodyHtml = "";
    if (!desk.proposed_actions.length && !savedDecision) {
      bodyHtml = `
        <div class="decision-body">
          <p style="margin:0;color:var(--text-secondary)">
            <strong>Nenhuma medida restritiva proposta:</strong> ${esc(desk.justification)}
          </p>
        </div>`;
    } else if (!savedDecision) {
      const savedDraft = state.draftNotesByAcc[ws.account_id] || "";
      bodyHtml = `
        <div class="decision-body">
          <div class="decision-justification">
            <strong>Fundamentação:</strong> ${esc(shortSummaries[summary] || summary)}
            Saldo líquido (24h): <strong>${BRL.format(ws.concrete_facts.ledger_summary_24h.inbound_total - ws.concrete_facts.ledger_summary_24h.outbound_total)}</strong>.
          </div>
          <div class="table-scroll" style="max-height:260px;border:1px solid var(--border-subtle);border-radius:6px">
            <table class="forensic-table">
              <thead>
                <tr>
                  <th style="width:36px">Exec.</th>
                  <th>ID</th>
                  <th>Ação Proposta</th>
                  <th>Origem da Regra</th>
                  <th>Justificativa Específica</th>
                  <th class="num">Impacto Financeiro</th>
                </tr>
              </thead>
              <tbody>
                ${desk.proposed_actions
                  .map((a) => {
                    const checked = selSet.has(a.action_id);
                    const isExt = a.origin === "extensao_cascata_med2";
                    const impact =
                      a.type === "bloquear_conta"
                        ? `Preserva ~${BRL.format(a.estimated_preserved || 0)}`
                        : `Devolução ${BRL.format(a.amount || 0)}`;
                    return `
                    <tr class="decision-action-row" data-action-row data-action-id="${esc(a.action_id)}">
                      <td><input type="checkbox" data-toggle-action="${esc(a.action_id)}" ${checked ? "checked" : ""} aria-label="Selecionar ${esc(a.action_id)}"></td>
                      <td class="mono"><strong>${esc(a.action_id)}</strong></td>
                      <td><strong>${esc(a.label)}</strong></td>
                      <td>${isExt ? `<span class="mini-tag tag-med2">Cascata MED 2.0</span>` : `<span class="mini-tag">Agente Decisão</span>`}</td>
                      <td class="small">${esc(a.reason)}</td>
                      <td class="num"><strong style="color:${a.type === "bloquear_conta" ? "var(--green-600)" : "var(--blue-600)"}">${impact}</strong></td>
                    </tr>`;
                  })
                  .join("")}
              </tbody>
            </table>
          </div>

          <div class="decision-sim-strip">
            <div>
              <strong>Ações selecionadas: ${selSet.size}/${desk.proposed_actions.length}</strong>
              <span class="decision-select-controls">
                <button type="button" class="btn-link-corr" data-select-actions="all">Selecionar todas</button>
                <button type="button" class="btn-link-corr" data-select-actions="none">Desmarcar todas</button>
              </span>
            </div>
            <div class="decision-sim-values">
              Bloqueio estimado: <strong style="color:var(--green-600)">${BRL.format(selectedPreserved)}</strong> ·
              Ordens MED: <strong style="color:var(--blue-600)">${BRL.format(selectedReturns)}</strong>
            </div>
          </div>

          <div class="decision-form-grid">
            <div class="field-group">
              <label for="analyst-name-input">Analista Responsável *</label>
              <input id="analyst-name-input" class="input-text" placeholder="Ex.: Ana Paula · Perícia PLD" maxlength="80" value="${esc(analystStore.get())}">
            </div>
            <div class="field-group">
              <label for="analyst-note-input">
                <span>Parecer / Nota Técnica Auditável</span>
                <button type="button" class="btn-link-corr" id="btn-autodraft-note">✎ Gerar minuta dos quesitos</button>
              </label>
              <textarea id="analyst-note-input" class="input-area" placeholder="Registre a fundamentação pericial da decisão (ex.: incompatibilidade cadastral, dwell time e cascata MED 2.0)…">${esc(savedDraft)}</textarea>
            </div>
          </div>

          <div class="decision-cta-row">
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              <button type="button" class="btn btn-danger" data-submit-decision="reject">
                ✕ Rejeitar Caso (Descartar Ações)
              </button>
              <button type="button" class="btn btn-primary" data-submit-decision="approve" ${selSet.size === 0 ? "disabled" : ""}>
                ✓ Aprovar e Executar (${selSet.size} ${selSet.size === 1 ? "ação" : "ações"})
              </button>
            </div>
          </div>
        </div>`;
    } else {
      const ok = savedDecision.status === "aprovado";
      const notices = desk.notifications;
      const feedback = desk.feedback;
      bodyHtml = `
        <div class="decision-body">
          <div class="post-decision-banner ${ok ? "approved" : "rejected"}">
            <div>
              <div style="font-weight:700;font-size:13.5px">
                ${ok ? `✓ Decisão Executada (${savedDecision.executed_count} ações)` : `✕ Caso Rejeitado — Nenhuma Ação Executada`}
              </div>
              <div class="small" style="margin-top:3px">
                Assinado por <strong>${esc(savedDecision.decided_by)}</strong> às ${fmtTime(savedDecision.decided_at)}
                ${ok ? ` · Bloqueio estimado na simulação: <strong>${BRL.format(savedDecision.amount_preserved_cascade)}</strong> · Ordens MED simuladas: <strong>${BRL.format(savedDecision.amount_requested_back)}</strong>` : ""}
              </div>
              ${savedDecision.technical_note ? `<div class="small muted" style="margin-top:5px"><strong>Parecer registrado:</strong> "${esc(savedDecision.technical_note)}"</div>` : ""}
            </div>
            <div style="display:flex;gap:7px;flex-wrap:wrap">
              ${ok && !notices ? `<button type="button" class="btn btn-primary" id="btn-trigger-notices">✉ Redigir Avisos (Titular e Vítimas)</button>` : ""}
              ${!feedback ? `
                <button type="button" class="btn btn-secondary" data-submit-feedback="fraud">Confirmar Fraude (+10% pesos)</button>
                <button type="button" class="btn btn-secondary" data-submit-feedback="legit">Registrar Falso Positivo (-10% pesos)</button>
              ` : ""}
            </div>
          </div>

          ${notices ? `
            <div>
              <div style="display:flex;justify-content:space-between;align-items:center">
                <strong>Comunicações Institucionais Geradas (${notices.messages.length})</strong>
                <button type="button" class="btn-link-corr" id="btn-copy-notices">Copiar textos</button>
              </div>
              ${notices.messages
                .map(
                  (m) => `
                <div class="notice-card">
                  <div class="small"><strong>Destinatário: ${m.audience === "titular" ? "Titular Bloqueado" : "Vítima Contestante"}</strong> (<span class="mono">${esc(m.account_id)}</span>)</div>
                  <div class="small muted" style="margin-top:3px">${esc(m.message)}</div>
                </div>`
                )
                .join("")}
            </div>` : ""}

          ${feedback ? `
            <div class="notice-card" style="background:var(--bg-calc);border-color:var(--border-calc)">
              <div style="font-weight:700">Ciclo de Aprendizado Supervisionado Concluído (${feedback.label === "fraude" ? "Fraude Confirmada" : "Falso Positivo Legítimo"})</div>
              <div class="small" style="margin-top:3px">
                Recalibração do Score desta conta após ajuste de pesos: <strong class="mono">${NUM.format(feedback.score_before)} → ${NUM.format(feedback.score_after_learning)}</strong>.
              </div>
              <div class="small muted" style="margin-top:4px">
                ${Object.entries(feedback.weight_changes || {})
                  .map(([lbl, ch]) => `${esc(lbl)}: <span class="mono">${NUM.format(ch.before)} → ${NUM.format(ch.after)}</span>`)
                  .join(" · ") || "Nenhum sinal com intensidade >= 50% para recalibrar."}
              </div>
            </div>` : ""}
        </div>`;
    }

    sec.innerHTML = `
      ${bodyHtml}
      <div id="decision-status" class="decision-status" role="status"></div>
      <div id="decision-review" class="decision-review" hidden></div>
    `;
    resizeDecisionNote();
  }

  function renderLedger() {
    const ws = inspected || state.ws;
    const container = $("#context-body");
    if (!ws) { container.textContent = "Selecione uma conta para consultar o Livro-Razão."; return; }
    const facts = ws.concrete_facts;

      const allTxs = facts.transactions, disputes = facts.disputes;
      const filters = [["all", `Todas (${allTxs.length})`], ["in", `Entradas (${allTxs.filter((t) => t.hop_level < 0).length})`], ["hop1", `1º Salto (${allTxs.filter((t) => t.hop_level === 1).length})`], ["hop2", `Cascata 2º+ Salto (${allTxs.filter((t) => t.hop_level >= 2).length})`], ["disputes", `⚑ Relatos MED (${disputes.length})`]];
      const filterButton = ([key, label]) => `<button type="button" class="fpill ${ledgerFilter === key ? "active" : ""}" data-context-ledger-filter="${key}">${label}</button>`;
      const timelineOpen = $("#graph-timeline").classList.contains("is-open");
      const controls = `<div class="context-ledger-toolbar"><div class="filter-pills context-ledger-filters">${filters.map(filterButton).join("")}</div><button type="button" class="btn btn-secondary context-timeline-toggle" id="timeline-toggle" aria-expanded="${timelineOpen}" aria-controls="graph-timeline">${timelineOpen ? "Fechar linha do tempo" : "Ver linha do tempo"}</button></div>`;
      const records = ledgerFilter === "disputes" ? disputes : allTxs.filter((t) => ledgerFilter === "all" || (ledgerFilter === "in" && t.hop_level < 0) || (ledgerFilter === "hop1" && t.hop_level === 1) || (ledgerFilter === "hop2" && t.hop_level >= 2));
      const columns = ledgerFilter === "disputes" ? '<th>Transação</th><th>Vítima / Banco Origem</th><th>Conta Recebedora</th><th>Relato da Vítima</th><th>Reação após Pix</th><th class="num">Valor Contestado</th>' : '<th>TX ID</th><th>Horário</th><th>Camada</th><th>Origem</th><th>Destino</th><th>Canal</th><th class="num">Valor</th><th>Situação</th>';
      const rows = records.map((item) => {
        if (ledgerFilter === "disputes") return `<tr class="row-disputed ${timelineSelected === item.transaction_id ? "row-highlighted" : ""}" data-context-tx="${esc(item.transaction_id)}"><td class="mono">${esc(item.transaction_id)}</td><td><strong>${esc(item.src_account_id)}</strong> · ${esc(item.src_holder)}<div class="small muted">${esc(item.src_institution)}</div></td><td class="mono">${esc(item.dst_account_id)} ${item.is_direct ? "" : '<span class="mini-tag tag-disp">A Montante</span>'}</td><td>${esc(item.reason)}</td><td class="mono">${item.victim_reaction_minutes == null ? "—" : `+${number(item.victim_reaction_minutes)} min`}</td><td class="num"><strong>${esc(money(item.amount))}</strong></td></tr>`;
        const hopClass = item.hop_level < 0 ? "hop-in" : item.hop_level === 1 ? "hop-out1" : "hop-out2";
        return `<tr class="${item.disputed ? "row-disputed" : ""} ${timelineSelected === item.tx_id ? "row-highlighted" : ""}" data-context-tx="${esc(item.tx_id)}"><td class="mono">${esc(item.tx_id)}</td><td class="mono">${esc(new Date(item.at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }))} <span class="muted">(-${number(item.minutes_ago)}m)</span></td><td><span class="hop-badge ${hopClass}">${esc(item.direction_label).replace(/ \(([^)]*Salto[^)]*)\)/, "<br>($1)")}</span></td><td><span class="mono">${esc(item.src_account_id)}</span><div class="small muted">${esc(item.src_institution)} · ${number(item.src_age_days)}d</div></td><td><span class="mono">${esc(item.dst_account_id)}</span><div class="small muted">${esc(item.dst_institution)} · <strong style="color:${item.dst_age_days < 30 ? "var(--red-600)" : "inherit"}">${number(item.dst_age_days)}d</strong></div></td><td class="mono">${esc(item.channel)}</td><td class="num"><strong>${esc(money(item.amount))}</strong></td><td>${item.disputed ? '<span class="mini-tag tag-disp ledger-dispute-badge">⚑ Contestada<br>MED</span>' : '<span class="muted small">Liquidada</span>'}</td></tr>`;
      }).join("");
      const html = `<div class="ep-box ep-fact"><div class="context-section-content">${controls}${rows ? `<div class="table-scroll context-ledger-table"><table class="forensic-table"><thead><tr>${columns}</tr></thead><tbody>${rows}</tbody></table></div>` : `<p class="context-note context-section-text">Nenhum registro para o filtro selecionado.</p>`}</div></div>`;

    container.innerHTML = html;
  }
  function highlightTransactions(txs, accountId = inspected?.account_id) {
    const ids = new Set(txs.map((t) => t.tx_id));
    const nodes = new Set([accountId]);
    for (const t of txs) { nodes.add(t.src_account_id); nodes.add(t.dst_account_id); }
    state.graphFilter = { type: "evidence", nodes: [...nodes], transactions: [...ids] };
    renderGraph();
  }
  function highlightRetention(cascade) {
    if (!state.ws) return;
    const accounts = new Set(cascade.layers.filter((layer) => layer.retained_amount > 0).map((layer) => layer.account_id));
    const nodes = state.ws.topology.nodes.filter((node) => accounts.has(node.account_id)).map((node) => node.account_id);
    const transactions = state.ws.topology.edges
      .filter((edge) => accounts.has(edge.source) && accounts.has(edge.target))
      .flatMap((edge) => edge.tx_ids || []);
    state.graphFilter = nodes.length ? { type: "evidence", source: "med-retention", nodes, transactions } : null;
    renderGraph();
  }
  function renderTimeline() {
    const ws = inspected || state.ws;
    $("#timeline-content").innerHTML = ws ? window.SafeOneTimeline.render(ws.timeline, {
      correlationFilter: timelineSelected ? { type: "tx", value: timelineSelected } : null,
      dark: document.documentElement.getAttribute("data-theme") === "dark",
    }) : '<p class="small muted">Selecione uma conta para ver a linha do tempo.</p>';
  }
  $("#context-body").addEventListener("click", (event) => {
    const toggle = event.target.closest("#timeline-toggle");
    if (!toggle) return;
    const panel = $("#graph-timeline");
    const open = panel.classList.toggle("is-open");
    $(".graph-hint").hidden = open;
    panel.inert = !open;
    panel.setAttribute("aria-hidden", String(!open));
    toggle.setAttribute("aria-expanded", String(open));
    toggle.textContent = open ? "Fechar linha do tempo" : "Ver linha do tempo";
    if (open) {
      renderTimeline();
    } else if (timelineSelected) {
      const selectedTx = timelineSelected;
      timelineSelected = null;
      if (state.graphFilter?.type === "evidence" && state.graphFilter.transactions.includes(selectedTx)) {
        state.graphFilter = null;
        renderGraph();
      }
      document.querySelectorAll("#context-body [data-context-tx].row-highlighted").forEach((row) => row.classList.remove("row-highlighted"));
    }
  });
  $("#timeline-content").addEventListener("click", (event) => {
    const marker = event.target.closest(".tl-marker[data-tx-select]");
    const ws = inspected || state.ws;
    if (!marker || !ws) return;
    const tx = ws.concrete_facts.transactions.find((item) => item.tx_id === marker.dataset.txSelect);
    if (!tx) return;
    timelineSelected = tx.tx_id;
    ledgerFilter = "all";
    highlightTransactions([tx], ws.account_id);
    renderTimeline();
    if (inspected && contextTab === "razao") {
      renderLedger();
      const row = [...document.querySelectorAll("#context-body [data-context-tx]")].find((item) => item.dataset.contextTx === tx.tx_id);
      row?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  });
  function evidenceForSignal(signal) {
    const txs = inspected.concrete_facts.transactions, id = inspected.account_id;
    if (signal.correlation_filter === "disputed") return txs.filter((t) => t.disputed);
    if (signal.correlation_filter === "inbound") return txs.filter((t) => t.dst_account_id === id);
    if (signal.correlation_filter === "hops") return txs.filter((t) => t.src_account_id === id);
    if (signal.correlation_filter === "focus_account") return [];
    return txs.filter((t) => t.src_account_id === id || t.dst_account_id === id);
  }
  let actionHoverFilter = null;
  let ledgerHoverFilter = null;
  let riskHoverFilter = null;
  $("#context-body").addEventListener("pointerover", (event) => {
    const row = event.target.closest("[data-context-signal]");
    if (contextTab !== "risco" || !row || !inspected || activeSignal || row.contains(event.relatedTarget)) return;
    const signal = inspected.calculated_metrics.signals.find((item) => item.name === row.dataset.contextSignal);
    if (!signal) return;
    if (!riskHoverFilter) riskHoverFilter = { previous: state.graphFilter };
    highlightTransactions(evidenceForSignal(signal));
  });
  $("#context-body").addEventListener("pointerout", (event) => {
    const row = event.target.closest("[data-context-signal]");
    if (!row || row.contains(event.relatedTarget) || !riskHoverFilter) return;
    state.graphFilter = riskHoverFilter.previous;
    riskHoverFilter = null;
    renderGraph();
  });
  $("#context-body").addEventListener("pointerover", (event) => {
    const row = event.target.closest("[data-context-tx]");
    if (contextTab !== "razao" || !row || !inspected || timelineSelected || row.contains(event.relatedTarget)) return;
    const tx = inspected.concrete_facts.transactions.find((item) => item.tx_id === row.dataset.contextTx);
    if (!tx || !state.ws?.topology.edges.some((edge) => (edge.tx_ids || []).includes(tx.tx_id))) return;
    if (!ledgerHoverFilter) ledgerHoverFilter = { previous: state.graphFilter };
    highlightTransactions([tx]);
  });
  $("#context-body").addEventListener("pointerout", (event) => {
    const row = event.target.closest("[data-context-tx]");
    if (!row || row.contains(event.relatedTarget) || !ledgerHoverFilter) return;
    state.graphFilter = ledgerHoverFilter.previous;
    ledgerHoverFilter = null;
    renderGraph();
  });
  $("#context-body").addEventListener("pointerover", (event) => {
    const row = event.target.closest("[data-action-row]");
    if (!row || !inspected || row.contains(event.relatedTarget)) return;
    const action = inspected.decision_desk.proposed_actions.find((item) => item.action_id === row.dataset.actionId);
    if (!action || !state.ws) return;
    let filter;
    if (action.type === "bloquear_conta") {
      const visible = [...document.querySelectorAll("#graph-canvas .g-node[data-node-select]")].some((node) => node.dataset.nodeSelect === action.target);
      if (!visible) return;
      filter = { type: "evidence", nodes: [action.target], transactions: [] };
    } else {
      const tx = inspected.concrete_facts.transactions.find((item) => item.tx_id === action.target);
      if (!tx || !state.ws.topology.edges.some((edge) => (edge.tx_ids || []).includes(tx.tx_id))) return;
      filter = { type: "evidence", nodes: [tx.src_account_id, tx.dst_account_id], transactions: [tx.tx_id] };
    }
    if (!actionHoverFilter) actionHoverFilter = { previous: state.graphFilter };
    state.graphFilter = filter;
    renderGraph();
  });
  $("#context-body").addEventListener("pointerout", (event) => {
    const row = event.target.closest("[data-action-row]");
    if (!row || row.contains(event.relatedTarget) || !actionHoverFilter) return;
    state.graphFilter = actionHoverFilter.previous;
    actionHoverFilter = null;
    renderGraph();
  });
  function resizeDecisionNote() {
    const note = $("#analyst-note-input");
    if (!note) return;
    note.style.height = "auto";
    note.style.height = `${Math.min(232, Math.max(116, note.scrollHeight))}px`;
  }
  function saveDecisionDraft() {
    if (!inspected) return;
    const name = $("#analyst-name-input");
    const note = $("#analyst-note-input");
    if (name) analystStore.set(name.value);
    if (note) state.draftNotesByAcc[inspected.account_id] = note.value;
  }
  async function refreshDecisionAccount(id) {
    const [ws, overview] = await Promise.all([api(`/api/accounts/${encodeURIComponent(id)}/workspace`), api("/api/overview")]);
    state.workspaces[id] = ws;
    state.overview = overview;
    $("#queue-badge").textContent = overview.kpis.suspicious_cases_count;
    $("#directory-badge").textContent = overview.kpis.total_accounts_network;
    renderList();
    if (inspected?.account_id === id) {
      inspected = ws;
      if (contextTab === "decisao") renderDecisionSection();
    }
  }
  function decisionMessage(message, isError = false) {
    const area = $("#decision-status");
    if (area) { area.textContent = message; area.classList.toggle("decision-error", isError); }
  }
  function prepareDecision(approve) {
    if (!inspected) return;
    saveDecisionDraft();
    const name = $("#analyst-name-input")?.value.trim() || "";
    if (!name) { decisionMessage("Informe o nome do analista responsável.", true); $("#analyst-name-input")?.focus(); return; }
    const selected = state.selectedActionsByAcc[inspected.account_id];
    if (approve && !selected?.size) { decisionMessage("Selecione ao menos uma ação.", true); return; }
    const chosen = inspected.decision_desk.proposed_actions.filter((a) => selected?.has(a.action_id));
    const review = $("#decision-review");
    review.innerHTML = `<strong>${approve ? "Confirmar aprovação da simulação" : "Confirmar rejeição do caso"}</strong><p>Analista: ${esc(name)} · Conta: ${esc(inspected.account_id)}</p>${approve ? `<ul>${chosen.map((a) => `<li>${esc(a.action_id)} — ${esc(a.label)}</li>`).join("")}</ul>` : "<p>As ações propostas serão descartadas.</p>"}<div class="decision-review-buttons"><button type="button" class="btn btn-secondary" data-decision-cancel>Cancelar</button><button type="button" class="btn ${approve ? "btn-primary" : "btn-danger"}" data-decision-confirm="${approve ? "approve" : "reject"}">Confirmar ${approve ? "aprovação" : "rejeição"}</button></div>`;
    review.hidden = false;
    review.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }
  async function executeDecision(approve, button) {
    if (!inspected) return;
    const id = inspected.account_id;
    const analyst = $("#analyst-name-input")?.value.trim() || "";
    const note = $("#analyst-note-input")?.value.trim() || "";
    const selected = state.selectedActionsByAcc[id] || new Set();
    if (!analyst || (approve && !selected.size)) { decisionMessage("Informe o analista e selecione as ações necessárias.", true); return; }
    button.disabled = true;
    try {
      await api(`/api/accounts/${encodeURIComponent(id)}/decision`, { method: "POST", body: JSON.stringify({ approved: approve, analyst_name: analyst, selected_action_ids: [...selected], technical_note: note, validated_questions: [] }) });
      await refreshDecisionAccount(id);
    } catch (err) { if (inspected?.account_id === id) { decisionMessage(err.message, true); button.disabled = false; } }
  }
  async function runDecisionFollowup(kind, button) {
    if (!inspected) return;
    const id = inspected.account_id;
    button.disabled = true;
    try {
      const notifications = kind === "notices";
      await api(`/api/accounts/${encodeURIComponent(id)}/${notifications ? "notifications" : "feedback"}`, notifications ? { method: "POST" } : { method: "POST", body: JSON.stringify({ was_fraud: kind === "fraud", analyst_name: analystStore.get() }) });
      await refreshDecisionAccount(id);
    } catch (err) { if (inspected?.account_id === id) { decisionMessage(err.message, true); button.disabled = false; } }
  }
  document.querySelectorAll("[data-context-tab]").forEach((b) => b.addEventListener("click", () => {
    if (contextTab === "risco" && b.dataset.contextTab !== "risco" && riskHoverFilter) {
      state.graphFilter = riskHoverFilter.previous;
      riskHoverFilter = null;
      renderGraph();
    }
    if (contextTab === "razao" && b.dataset.contextTab !== "razao" && ledgerHoverFilter) {
      state.graphFilter = ledgerHoverFilter.previous;
      ledgerHoverFilter = null;
      renderGraph();
    }
    if (contextTab === "razao" && b.dataset.contextTab !== "razao" && $("#graph-timeline").classList.contains("is-open")) $("#timeline-toggle")?.click();
    if (contextTab === "razao" && b.dataset.contextTab !== "razao" && timelineSelected) {
      timelineSelected = null;
      state.graphFilter = null;
      renderGraph();
    }
    if (contextTab === "risco" && b.dataset.contextTab !== "risco" && activeSignal) {
      activeSignal = null;
      state.graphFilter = null;
      renderGraph();
    }
    if (contextTab === "med" && b.dataset.contextTab !== "med" && state.graphFilter?.source === "med-retention") {
      state.graphFilter = null;
      renderGraph();
    }
    saveDecisionDraft(); contextTab = b.dataset.contextTab; contextMode = null; renderContext();
  }));
  $("#context-body").addEventListener("input", (event) => {
    if (event.target.id === "analyst-note-input") resizeDecisionNote();
    if (event.target.id === "analyst-name-input" || event.target.id === "analyst-note-input") saveDecisionDraft();
  });
  $("#context-body").addEventListener("change", (event) => {
    const checkbox = event.target.closest("[data-toggle-action]");
    if (!checkbox || !inspected) return;
    const selected = state.selectedActionsByAcc[inspected.account_id];
    if (!selected) return;
    if (checkbox.checked) selected.add(checkbox.dataset.toggleAction); else selected.delete(checkbox.dataset.toggleAction);
    if (actionHoverFilter) { state.graphFilter = actionHoverFilter.previous; actionHoverFilter = null; renderGraph(); }
    saveDecisionDraft();
    const scroll = checkbox.closest(".table-scroll");
    const top = scroll?.scrollTop || 0, left = scroll?.scrollLeft || 0;
    const bodyTop = $("#context-body").scrollTop;
    renderDecisionSection();
    const next = $("#decision-section .table-scroll");
    if (next) { next.scrollTop = top; next.scrollLeft = left; }
    $("#context-body").scrollTop = bodyTop;
  });
  $("#context-body").addEventListener("click", (event) => {
    const selectActions = event.target.closest("[data-select-actions]");
    if (selectActions && inspected) {
      saveDecisionDraft();
      const id = inspected.account_id;
      state.selectedActionsByAcc[id] = new Set(selectActions.dataset.selectActions === "all" ? inspected.decision_desk.proposed_actions.map((action) => action.action_id) : []);
      if (selectActions.dataset.selectActions === "none") {
        state.selected = null;
        state.graphFilter = null;
        actionHoverFilter = null;
        renderGraph();
      }
      const bodyTop = $("#context-body").scrollTop;
      const scroll = $("#decision-section .table-scroll");
      const top = scroll?.scrollTop || 0, left = scroll?.scrollLeft || 0;
      renderDecisionSection();
      const next = $("#decision-section .table-scroll");
      if (next) { next.scrollTop = top; next.scrollLeft = left; }
      $("#context-body").scrollTop = bodyTop;
      return;
    }
    const actionRow = event.target.closest("[data-action-row]");
    if (actionRow && !event.target.closest('input[type="checkbox"]')) { actionRow.querySelector('input[type="checkbox"]')?.click(); return; }
    const draft = event.target.closest("#btn-autodraft-note");
    if (draft && inspected) {
      const questions = inspected.forensic_questions.filter((q) => q.tone === "risk" || q.tone === "safe").slice(0, 4);
      $("#analyst-note-input").value = questions.map((q) => `${q.id} — ${q.verdict}\n${q.pre_answer}`).join("\n\n");
      resizeDecisionNote();
      saveDecisionDraft(); return;
    }
    const submit = event.target.closest("[data-submit-decision]");
    if (submit) { prepareDecision(submit.dataset.submitDecision === "approve"); return; }
    if (event.target.closest("[data-decision-cancel]")) { $("#decision-review").hidden = true; return; }
    const confirm = event.target.closest("[data-decision-confirm]");
    if (confirm) { executeDecision(confirm.dataset.decisionConfirm === "approve", confirm); return; }
    const notices = event.target.closest("#btn-trigger-notices");
    if (notices) { runDecisionFollowup("notices", notices); return; }
    const feedback = event.target.closest("[data-submit-feedback]");
    if (feedback) { runDecisionFollowup(feedback.dataset.submitFeedback, feedback); return; }
    if (event.target.closest("#btn-copy-notices")) {
      const content = inspected?.decision_desk.notifications?.display_text || "";
      if (!navigator.clipboard) { decisionMessage("Área de transferência indisponível neste navegador.", true); return; }
      navigator.clipboard.writeText(content).then(() => decisionMessage("Avisos copiados.")).catch(() => decisionMessage("Não foi possível copiar os avisos.", true));
      return;
    }
    const filter = event.target.closest("[data-context-ledger-filter]");
    if (filter) { ledgerFilter = filter.dataset.contextLedgerFilter; renderLedger(); return; }
    const signal = event.target.closest("[data-context-signal]");
    if (signal && inspected) {
      const id = signal.dataset.contextSignal;
      riskHoverFilter = null;
      if (activeSignal === id) {
        activeSignal = null;
        state.graphFilter = null;
        renderGraph();
      } else {
        activeSignal = id;
        timelineSelected = null;
        const item = inspected.calculated_metrics.signals.find((s) => s.name === id);
        if (item) highlightTransactions(evidenceForSignal(item));
        renderTimeline();
      }
      renderContext();
      return;
    }
    const tx = event.target.closest("[data-context-tx]");
    if (tx && inspected) {
      const matches = inspected.concrete_facts.transactions.filter((t) => t.tx_id === tx.dataset.contextTx);
      if (matches.length) {
        ledgerHoverFilter = null;
        const id = matches[0].tx_id;
        if (timelineSelected === id) {
          timelineSelected = null;
          state.graphFilter = null;
          renderGraph();
        } else {
          timelineSelected = id;
          activeSignal = null;
          highlightTransactions(matches);
        }
        renderTimeline();
        document.querySelectorAll("#context-body [data-context-tx]").forEach((item) => item.classList.toggle("row-highlighted", item.dataset.contextTx === timelineSelected));
      }
    }
  });
  $("#context-close").addEventListener("click", (event) => {
    const closed = $(".graph-layout").classList.toggle("context-rail-closed");
    if (closed) {
      clearTimeout(focusTimer);
      if ($("#graph-timeline").classList.contains("is-open")) $("#timeline-toggle")?.click();
      saveDecisionDraft();
      ++inspectRequest;
      inspected = null;
      state.selected = null;
      state.graphFilter = null;
      actionHoverFilter = null;
      ledgerHoverFilter = null;
      riskHoverFilter = null;
      $("#context-identity").textContent = "Selecione um nó no grafo.";
      $("#context-body").textContent = "Clique em um nó para ver os dados da conta.";
      renderGraph();
      timelineSelected = null;
      renderTimeline();
    }
    event.currentTarget.setAttribute("aria-expanded", String(!closed));
    event.currentTarget.setAttribute("aria-label", closed ? "Abrir inspetor" : "Fechar inspetor");
    event.currentTarget.title = closed ? "Abrir inspetor" : "Fechar inspetor";
    event.currentTarget.textContent = closed ? "‹" : "›";
    if (!closed && lastInspected?.graph === state.current) inspectAccount(lastInspected.account);
  });
  async function search() {
    const request = ++state.searchRequest;
    try {
      const data = await api(`/api/accounts?q=${encodeURIComponent($("#dir-search-input").value)}&filter_kind=${encodeURIComponent(state.dirFilter)}&limit=70`);
      if (request !== state.searchRequest) return;
      state.dirData = data; renderDirectory();
    } catch (err) { if (request === state.searchRequest) $("#dir-meta").textContent = err.message; }
  }
  function setTab(tab) {
    state.tab = tab;
    for (const name of ["queue", "search"]) {
      $(`#tab-${name}`).classList.toggle("active", name === tab);
      $(`#tab-${name}`).setAttribute("aria-selected", String(name === tab));
      $(`#panel-${name}`).hidden = name !== tab;
    }
    if (tab === "search") search();
  }
  document.querySelectorAll("[data-qtab]").forEach((button) => button.addEventListener("click", () => setTab(button.dataset.qtab)));
  document.querySelectorAll("[data-dir-filter]").forEach((button) => button.addEventListener("click", () => {
    state.dirFilter = button.dataset.dirFilter;
    document.querySelectorAll("[data-dir-filter]").forEach((item) => item.classList.toggle("active", item === button));
    search();
  }));
  let timer;
  $("#dir-search-input").addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(search, 180); });
  $("#zone-query").addEventListener("click", (event) => {
    const button = event.target.closest("[data-open-account]");
    if (!button) return;
    if ($("#graph-timeline").classList.contains("is-open")) $("#timeline-toggle")?.click();
    if (!$('.graph-layout').classList.contains("query-collapsed")) $("#btn-toggle-query").click();
    inspector.hidden = true;
    $(".graph-layout").classList.remove("inspector-open", "context-rail-closed");
    openAccount(button.dataset.openAccount, { fitGraph: true });
  });
  $("#btn-toggle-query").addEventListener("click", (event) => {
    const collapsed = $(".graph-layout").classList.toggle("query-collapsed");
    const button = event.currentTarget;
    button.setAttribute("aria-expanded", String(!collapsed));
    button.setAttribute("aria-label", collapsed ? "Abrir triagem" : "Fechar triagem");
    button.title = collapsed ? "Abrir triagem" : "Fechar triagem";
    button.textContent = collapsed ? "›" : "‹";
  });
  $("#group-origins").addEventListener("change", renderGraph);
  const canvas = $("#graph-canvas");
  let drag = null;
  canvas.addEventListener("wheel", (event) => {
    clearTimeout(focusTimer);
    const svg = canvas.querySelector(".viz-svg");
    if (!svg || !state.view) return;
    const matrix = svg.getScreenCTM();
    if (!matrix) return;
    event.preventDefault();
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    const [x, y, width, height] = state.view.box;
    const scale = Math.min(4, Math.max(0.25, width / state.view.initial[2] * Math.exp(event.deltaY * 0.001)));
    const factor = scale * state.view.initial[2] / width;
    state.view.box = [point.x - (point.x - x) * factor, point.y - (point.y - y) * factor, width * factor, height * factor];
    svg.setAttribute("viewBox", state.view.box.join(" "));
  }, { passive: false });
  canvas.addEventListener("pointerdown", (event) => {
    if (event.button !== 1 || !state.view || !canvas.querySelector(".viz-svg")) return;
    clearTimeout(focusTimer);
    event.preventDefault();
    drag = { x: event.clientX, y: event.clientY, pointerId: event.pointerId };
    canvas.setPointerCapture(event.pointerId);
    canvas.classList.add("dragging");
  });
  canvas.addEventListener("pointermove", (event) => {
    if (!drag || event.pointerId !== drag.pointerId || !state.view) return;
    const svg = canvas.querySelector(".viz-svg");
    const matrix = svg?.getScreenCTM();
    if (!matrix) return;
    const inverse = matrix.inverse();
    const before = new DOMPoint(drag.x, drag.y).matrixTransform(inverse);
    const after = new DOMPoint(event.clientX, event.clientY).matrixTransform(inverse);
    state.view.box[0] += before.x - after.x;
    state.view.box[1] += before.y - after.y;
    svg.setAttribute("viewBox", state.view.box.join(" "));
    drag.x = event.clientX; drag.y = event.clientY;
  });
  function endDrag(event) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    drag = null;
    canvas.classList.remove("dragging");
  }
  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);
  canvas.addEventListener("lostpointercapture", endDrag);
  canvas.addEventListener("auxclick", (event) => { if (event.button === 1) event.preventDefault(); });
  $("#graph-canvas").addEventListener("click", (event) => {
    if (event.target.closest("[data-expand-origins]")) { $("#group-origins").checked = false; renderGraph(); return; }
    const node = event.target.closest("[data-node-select]");
    if (node) {
      inspectAccount(node.dataset.nodeSelect);
    }
  });
  // Ponte para o chat do Watson (watson.js): abrir, focar e destacar contas no grafo
  window.SafeOneGrafo = {
    current: () => state.current,
    selected: () => state.selected,
    hasNode: (id) => !!state.ws?.topology.nodes.some((n) => n.account_id === id),
    open(id) {
      if ($("#graph-timeline").classList.contains("is-open")) $("#timeline-toggle")?.click();
      inspector.hidden = true;
      $(".graph-layout").classList.remove("inspector-open", "context-rail-closed");
      return openAccount(id, { fitGraph: true });
    },
    inspect: (id) => inspectAccount(id),
    highlight(ids) {
      if (!state.ws) return;
      const nodes = new Set(ids.filter((id) => state.ws.topology.nodes.some((n) => n.account_id === id)));
      if (!nodes.size) return;
      nodes.add(state.current);
      const txs = state.ws.concrete_facts.transactions.filter((t) => nodes.has(t.src_account_id) && nodes.has(t.dst_account_id));
      state.graphFilter = { type: "evidence", nodes: [...nodes], transactions: txs.map((t) => t.tx_id), source: "watson" };
      renderGraph();
    },
    clearHighlight() {
      if (state.graphFilter?.source !== "watson") return;
      state.graphFilter = null;
      renderGraph();
    },
    async refresh() {
      const wasInspecting = !inspector.hidden && inspected ? inspected.account_id : null;
      state.overview = await api("/api/overview");
      renderQueue();
      if (state.current) await openAccount(state.current);
      if (wasInspecting) inspectAccount(wasInspecting);
    },
  };

  try { if (localStorage.getItem("safeone.theme") === "dark") document.documentElement.setAttribute("data-theme", "dark"); } catch (_) {}
  api("/api/overview").then((data) => {
    state.overview = data;
    $("#queue-badge").textContent = data.kpis.suspicious_cases_count;
    $("#directory-badge").textContent = data.kpis.total_accounts_network;
    renderQueue();
    $("#graph-canvas").textContent = "Selecione uma conta na lateral para visualizar o grafo.";
  }).catch((err) => { $("#case-queue-list").textContent = err.message; $("#graph-canvas").textContent = "Não foi possível carregar o grafo."; });
})();
