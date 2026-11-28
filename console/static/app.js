/* ==========================================================================
   SafeOne · Orquestrador da Bancada de Perícia Financeira (app.js)
   Coordena:
     - Zona 01: Fila Priorizada + Consulta Livre sobre 326 contas
     - Zona 02: Cabeçalho, Fatos Brutos vs. Cálculos Periciais, Grafo/Sankey +
                Linha do Tempo Sincronizada, Quesitos Q1–Q6, Livro-Razão e Decisão
     - Zona 03: Inspetor Contextual de Nó (com pivoteamento em 1 clique) + Sinais
     - Cross-Highlighting (Brushing & Linking) universal em toda a tela
   ========================================================================== */
(function () {
  "use strict";

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const BRL = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
  const NUM = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 });
  const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const REC_META = {
    bloquear_e_recuperar: { label: "Bloquear em Cascata e Recuperar Valores", tone: "critical" },
    bloqueio_cautelar_e_revisao: { label: "Bloqueio Cautelar e Revisão com Origem", tone: "warning" },
    monitorar: { label: "Manter em Monitoramento (Sem Bloqueio)", tone: "safe" },
  };

  const state = {
    overview: null,
    workspaces: {},
    currentAccount: null,
    trail: [],
    recentVisited: [],
    selectedNodeId: null,
    correlationFilter: null, // { type, value, label, key, src?, dst? }
    vizMode: "graph", // "graph" | "sankey"
    groupCleanOrigins: true,
    ledgerTab: "txs", // "txs" | "disputes"
    ledgerFilter: "all", // "all" | "in" | "hop1" | "hop2" | "disputed"
    selectedActionsByAcc: {}, // accId -> Set(actionId)
    validatedQuestionsByAcc: {}, // accId -> Set(qId)
    draftNotesByAcc: {}, // accId -> string
    queryTab: "queue", // "queue" | "search"
    dirQuery: "",
    dirFilter: "all",
    dirData: null,
    theme: "light",
  };

  // ------------------------------------------------------------------ Utilitários
  async function api(path, opts = {}) {
    const res = await fetch(path, {
      headers: { "Content-Type": "application/json" },
      ...opts,
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = Array.isArray(body.detail) ? body.detail[0]?.msg : body.detail;
      throw new Error(msg || `Erro HTTP ${res.status}`);
    }
    return body;
  }

  function toast(msg) {
    const el = $("#toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.remove("show"), 3400);
  }

  function scoreTone(score, hasUpstream = false) {
    if (score >= 85 || hasUpstream) return "critical";
    if (score >= 60) return "warning";
    return "safe";
  }

  function fmtTime(iso) {
    if (!iso) return "—";
    const d = new Date(iso);
    return d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  }

  function fmtDateShort(iso) {
    if (!iso) return "—";
    const d = new Date(iso);
    return d.toLocaleDateString("pt-BR");
  }

  const analystStore = {
    get: () => {
      try {
        return localStorage.getItem("safeone.analyst_name") || "";
      } catch {
        return "";
      }
    },
    set: (v) => {
      try {
        localStorage.setItem("safeone.analyst_name", v);
      } catch {
        /* ignore */
      }
    },
  };

  function showModal({ title, html, okText = "Confirmar", okClass = "btn-primary", showCancel = true }) {
    const m = $("#app-modal");
    $("#modal-title").textContent = title;
    $("#modal-body").innerHTML = html;
    const okBtn = $("#modal-ok-btn");
    okBtn.textContent = okText;
    okBtn.className = `btn ${okClass}`;
    const cancelBtn = m.querySelector('button[value="cancel"]');
    cancelBtn.hidden = !showCancel;
    m.returnValue = "";
    m.showModal();
    return new Promise((resolve) => {
      m.addEventListener("close", () => resolve(m.returnValue === "ok"), { once: true });
    });
  }

  // ------------------------------------------------------------------ Tema
  function applyTheme(theme) {
    state.theme = theme === "dark" ? "dark" : "light";
    document.documentElement.setAttribute("data-theme", state.theme);
    $("#theme-icon").textContent = state.theme === "dark" ? "☀" : "☾";
    $("#theme-label").textContent = state.theme === "dark" ? "Claro Pericial" : "Escuro SOC";
    try {
      localStorage.setItem("safeone.theme", state.theme);
    } catch {
      /* ignore */
    }
    if (state.currentAccount && state.workspaces[state.currentAccount]) {
      renderVizOnly();
    }
  }

  // ------------------------------------------------------------------ Inicialização e Varredura
  async function loadOverview(selectDefault = true) {
    try {
      state.overview = await api("/api/overview");
      renderGlobalKpis();
      renderQueue();
      if (selectDefault) {
        const hashAcc = decodeURIComponent(location.hash.slice(1)).trim().toUpperCase();
        const target = /^ACC-\d{3,6}$/.test(hashAcc)
          ? hashAcc
          : state.overview.cases[0]?.account_id || "ACC-900001";
        await openWorkspace(target, { resetTrail: true });
      }
    } catch (err) {
      $("#analysis-content").innerHTML = `<div class="panel-card loading-box"><p>Falha ao carregar varredura: ${esc(err.message)}</p></div>`;
    }
  }

  async function loadDirectory() {
    try {
      const q = encodeURIComponent(state.dirQuery);
      const fk = encodeURIComponent(state.dirFilter);
      state.dirData = await api(`/api/accounts?q=${q}&filter_kind=${fk}&limit=70`);
      renderDirectory();
    } catch (err) {
      $("#dir-meta").textContent = `Erro na consulta: ${err.message}`;
    }
  }

  // ------------------------------------------------------------------ Renderização: Topbar & Zona 01
  function renderGlobalKpis() {
    const k = state.overview.kpis;
    const medGain = Math.max(0, k.med2_cascade_recoverable_total - k.med1_recoverable_total);
    $("#directory-badge").textContent = k.total_accounts_network;
    $("#queue-badge").textContent = k.suspicious_cases_count;
    $("#global-kpis").innerHTML = `
      <div class="gkpi" title="Contas ativas avaliadas na janela de 2h sobre ${k.total_accounts_network} contas em ${k.total_institutions} instituições">
        <span class="gkpi-label">Varredura (2h)</span>
        <span class="gkpi-val">${k.accounts_evaluated_2h}/${k.total_accounts_network}</span>
      </div>
      <div class="gkpi gkpi-risk">
        <span class="gkpi-label">Fila Ativa</span>
        <span class="gkpi-val">${k.suspicious_cases_count} (${k.pending_decisions_count} pend.)</span>
      </div>
      <div class="gkpi">
        <span class="gkpi-label">Volume 24h</span>
        <span class="gkpi-val">${BRL.format(k.volume_under_analysis_24h)}</span>
      </div>
      <div class="gkpi gkpi-med2" title="MED 1.0 isolado: ${BRL.format(k.med1_recoverable_total)} → Ganho em Cascata MED 2.0: +${BRL.format(medGain)}">
        <span class="gkpi-label">Cascata MED 2.0</span>
        <span class="gkpi-val">${BRL.format(k.med2_cascade_recoverable_total)}</span>
      </div>
    `;
  }

  function renderQueue() {
    const cases = state.overview?.cases || [];
    if (!cases.length) {
      $("#case-queue-list").innerHTML = `<div class="small muted">Nenhum alerta acima do limiar.</div>`;
    } else {
      $("#case-queue-list").innerHTML = cases
        .map((c) => {
          const tone = scoreTone(c.score);
          const isCur = c.account_id === state.currentAccount;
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
              ${c.med2_recoverable > 0 ? `<span class="mini-tag tag-med2">MED2 ${BRL.format(c.med2_recoverable)}</span>` : ""}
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
          return `<button type="button" class="shortcut-chip ${aid === state.currentAccount ? "chip-critical" : ""}" data-open-account="${esc(aid)}">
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
        <button type="button" class="dir-item ${a.account_id === state.currentAccount ? "active" : ""}" data-open-account="${esc(a.account_id)}">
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

  // ------------------------------------------------------------------ Abrir / Pivotar Conta
  async function openWorkspace(accountId, { resetTrail = false, fromPivot = false } = {}) {
    const aid = accountId.trim().toUpperCase();
    state.currentAccount = aid;
    state.correlationFilter = null;
    state.ledgerFilter = "all";
    state.ledgerTab = "txs";
    history.replaceState(null, "", `#${aid}`);

    if (resetTrail) {
      state.trail = [aid];
    } else if (fromPivot) {
      const idx = state.trail.indexOf(aid);
      if (idx >= 0) state.trail = state.trail.slice(0, idx + 1);
      else state.trail.push(aid);
    } else {
      const idx = state.trail.indexOf(aid);
      if (idx >= 0) state.trail = state.trail.slice(0, idx + 1);
      else state.trail = [aid];
    }

    state.recentVisited = [aid, ...state.recentVisited.filter((x) => x !== aid)];
    renderBreadcrumbs();
    renderCorrelationBanner();
    renderQueue();
    if (state.dirData) renderDirectory();

    if (!state.workspaces[aid]) {
      $("#analysis-content").innerHTML = `<div class="panel-card loading-box"><div class="spinner"></div><p>Reconstruindo rastro multi-salto e métricas periciais de <span class="mono">${esc(aid)}</span>…</p></div>`;
    }

    try {
      const ws = await api(`/api/accounts/${aid}/workspace`);
      state.workspaces[aid] = ws;

      // Inicializa seleção padrão de ações propostas e quesitos
      if (!state.selectedActionsByAcc[aid]) {
        state.selectedActionsByAcc[aid] = new Set(
          ws.decision_desk.proposed_actions.filter((a) => a.default_selected).map((a) => a.action_id)
        );
      }
      if (!state.validatedQuestionsByAcc[aid]) {
        state.validatedQuestionsByAcc[aid] = new Set();
      }

      // Seleciona por padrão no Inspetor o 1º salto mais relevante (se houver) ou a própria conta
      const firstHop = ws.topology.nodes.find((n) => n.layer === 1);
      state.selectedNodeId = firstHop ? firstHop.account_id : aid;

      // Em redes pequenas (ex.: república com 6 moradores), expande todas as origens automaticamente
      const directOriginsCount = ws.topology.nodes.filter((n) => n.layer === -1).length;
      state.groupCleanOrigins = directOriginsCount > 6;

      if (state.currentAccount === aid) {
        renderQueue();
        renderWorkspace();
        renderInspector();
        renderAgentPrompts();
      }
    } catch (err) {
      $("#analysis-content").innerHTML = `<div class="panel-card loading-box"><p>Não foi possível abrir <span class="mono">${esc(aid)}</span>: ${esc(err.message)}</p></div>`;
    }
  }

  function renderBreadcrumbs() {
    const nav = $("#pivot-breadcrumbs");
    if (!state.trail.length) {
      nav.innerHTML = `<span class="muted">Selecione uma conta…</span>`;
      return;
    }
    nav.innerHTML =
      `<span class="muted small">Trilha:</span>` +
      state.trail
        .map((aid, idx) => {
          const isCur = idx === state.trail.length - 1;
          const sep = idx > 0 ? `<span class="crumb-sep">▸</span>` : "";
          return `${sep}<button type="button" class="crumb-btn ${isCur ? "current" : ""}" data-crumb-account="${esc(aid)}">${esc(aid)}</button>`;
        })
        .join("");
  }

  function setCorrelationFilter(filter) {
    if (
      filter &&
      state.correlationFilter &&
      state.correlationFilter.key === filter.key
    ) {
      state.correlationFilter = null;
    } else {
      state.correlationFilter = filter;
    }
    renderCorrelationBanner();
    renderVizOnly();
    renderQuestionsSync();
    renderLedgerOnly();
    renderInspectorSignalsSync();
  }

  function renderCorrelationBanner() {
    const b = $("#correlation-banner");
    if (!state.correlationFilter) {
      b.hidden = true;
      return;
    }
    b.hidden = false;
    $("#correlation-label").textContent = `Correlação ativa: ${state.correlationFilter.label}`;
  }

  // ------------------------------------------------------------------ Renderização: Zona 02 (Palco Principal)
  function renderWorkspace() {
    const ws = state.workspaces[state.currentAccount];
    if (!ws) return;

    const facts = ws.concrete_facts;
    const calc = ws.calculated_metrics;
    const acc = facts.account;
    const led = facts.ledger_summary_24h;
    const hist = facts.prior_history_30d;
    const casc = calc.cascade_recovery;
    const dwell = calc.dwell_time;
    const dist = calc.inflow_distribution;
    const tone = scoreTone(calc.score, calc.upstream_contamination.length > 0);

    const taintHtml = calc.upstream_contamination.length
      ? calc.upstream_contamination
          .map(
            (u) => `
          <div class="taint-alert">
            <div>
              <div class="taint-alert-title">⚠ Alerta de Contaminação de Rede (${u.hop_distance}º Salto a Montante)</div>
              <div class="taint-alert-desc">${esc(u.message)} Mesmo que o score isolado local seja menor, os recursos desta conta derivam diretamente de fraude investigada.</div>
            </div>
            <button type="button" class="btn btn-secondary" data-pivot-account="${esc(u.source_account_id)}">
              Ir p/ Origem ${esc(u.source_account_id)} ➔
            </button>
          </div>`
          )
          .join("")
      : "";

    const html = `
      ${taintHtml}

      <!-- 1. CABEÇALHO DE IDENTIFICAÇÃO DA CONTA EM FOCO -->
      <section class="panel-card subject-header">
        <div>
          <div class="subject-id-row">
            <span class="subject-acc-id">${esc(acc.account_id)}</span>
            <span class="holder-badge">${esc(acc.holder)} · ${esc(acc.holder_type)}</span>
            <span class="typology-pill ${calc.typology.tone}">${esc(calc.typology.label)}</span>
          </div>
          <div class="subject-meta-grid">
            <span>Instituição: <strong>${esc(acc.institution_name)} (${esc(acc.institution_code)})</strong></span>
            <span>Abertura: <strong>${fmtDateShort(acc.opened_at)} (há ${acc.age_days} dias)</strong></span>
            <span>Rede Mapeada (24h): <strong>${ws.topology.summary.total_nodes} contas em ${ws.topology.summary.total_institutions} instituições</strong></span>
          </div>
          <div class="small muted" style="margin-top:5px">${esc(calc.typology.summary)}</div>
        </div>

        <div class="subject-score-box" title="Média ponderada explicável dos 5 sinais do Sentinela (limiar de abertura de caso = ${calc.threshold})">
          <div class="score-ring-num ${tone}">${NUM.format(calc.score)}</div>
          <div class="score-ring-meta">
            <span class="epistemic-badge epistemic-calc">ƒ Score de Risco</span>
            <span class="small muted">Limiar: ${calc.threshold}/100 · ${calc.above_threshold ? "Caso Aberto" : "Abaixo do Limiar"}</span>
          </div>
        </div>
      </section>

      <!-- 2. SEPARAÇÃO EXPLÍCITA: DADOS CONCRETOS vs DADOS CALCULADOS -->
      <section class="epistemic-split" aria-label="Comparação entre fatos registrados e cálculos periciais">
        <div class="ep-box ep-fact">
          <div class="ep-head">
            <span class="epistemic-badge epistemic-fact">■ Dados Concretos (Fatos do Ledger)</span>
            <span class="ep-head-note">Registros imutáveis de cadastro e extrato</span>
          </div>
          <div class="ep-metrics-grid">
            <div class="ep-cell">
              <div class="ep-cell-label">Créditos Brutos (24h)</div>
              <div class="ep-cell-val val-in">${BRL.format(led.inbound_total)}</div>
              <div class="ep-cell-sub">${led.inbound_tx_count} transferência(s) de ${dist.distinct_institutions} banco(s)</div>
            </div>
            <div class="ep-cell">
              <div class="ep-cell-label">Débitos Brutos (24h)</div>
              <div class="ep-cell-val ${led.outbound_total > 0 ? "val-out" : ""}">${BRL.format(led.outbound_total)}</div>
              <div class="ep-cell-sub">${led.outbound_tx_count} saída(s) direta(s)</div>
            </div>
            <div class="ep-cell">
              <div class="ep-cell-label">Saldo Líquido na Janela</div>
              <div class="ep-cell-val val-keep">${BRL.format(led.net_balance_window)}</div>
              <div class="ep-cell-sub">${led.direct_disputes_count} contestação(ões) MED direta(s) (${BRL.format(led.direct_disputes_total)})</div>
            </div>
            <div class="ep-cell">
              <div class="ep-cell-label">Histórico Prévio (30 dias)</div>
              <div class="ep-cell-val">${BRL.format(hist.inbound_total)}</div>
              <div class="ep-cell-sub">${hist.inbound_tx_count} entrada(s) · conta com ${acc.age_days} dias</div>
            </div>
          </div>
        </div>

        <div class="ep-box ep-calc">
          <div class="ep-head">
            <span class="epistemic-badge epistemic-calc">ƒ Dados Calculados (Inferências Periciais)</span>
            <span class="ep-head-note">Passe o mouse em ƒ(x) para ver a fórmula</span>
          </div>
          <div class="ep-metrics-grid">
            <div class="ep-cell">
              <div class="ep-cell-label">
                <span>Taxa de Repasse (Pass-Through)</span>
                <span class="formula-tip" title="${esc(calc.pass_through.formula)}">ƒ(x)</span>
              </div>
              <div class="ep-cell-val ${calc.pass_through.percent >= 75 ? "val-risk" : ""}">${NUM.format(calc.pass_through.percent)}%</div>
              <div class="ep-cell-sub">${calc.pass_through.percent >= 75 ? "Drenagem típica de passagem" : "Retenção normal/integral"}</div>
            </div>
            <div class="ep-cell">
              <div class="ep-cell-label">
                <span>Dwell Time / Latência Mínima</span>
                <span class="formula-tip" title="${esc(dwell.formula)}">ƒ(x)</span>
              </div>
              <div class="ep-cell-val ${dwell.min_lag_minutes !== null && dwell.min_lag_minutes <= 30 ? "val-risk" : ""}">
                ${dwell.min_lag_minutes !== null ? `${dwell.min_lag_minutes} min` : "Sem saída"}
              </div>
              <div class="ep-cell-sub">
                ${dwell.fifo_avg_minutes !== null ? `Média FIFO: ${dwell.fifo_avg_minutes} min · Rajada: ${dwell.burst_duration_minutes}m` : `Rajada de entrada: ${dwell.burst_duration_minutes} min`}
              </div>
            </div>
            <div class="ep-cell">
              <div class="ep-cell-label">
                <span>Dispersão das Entradas (CV)</span>
                <span class="formula-tip" title="${esc(dist.formula)}">ƒ(x)</span>
              </div>
              <div class="ep-cell-val">${NUM.format(dist.cv_percent)}%</div>
              <div class="ep-cell-sub">${esc(dist.pattern_label)}</div>
            </div>
            <div class="ep-cell">
              <div class="ep-cell-label">
                <span>Recuperável MED 1.0 → MED 2.0</span>
                <span class="formula-tip" title="${esc(casc.formula)}">ƒ(x)</span>
              </div>
              <div class="ep-cell-val val-keep">${BRL.format(casc.med2_cascade_amount)}</div>
              <div class="ep-cell-sub">MED 1.0 isolado: ${BRL.format(casc.med1_only_amount)} (${NUM.format(casc.med1_share_pct)}% → ${NUM.format(casc.med2_share_pct)}%)</div>
            </div>
          </div>
        </div>
      </section>

      <!-- 3. VISUALIZAÇÃO DUPLA (GRAFO DE VÍNCULOS ↔ SANKEY MED 2.0) + LINHA DO TEMPO -->
      <section class="panel-card viz-module">
        <div class="viz-toolbar">
          <div class="viz-switcher" role="tablist" aria-label="Formato de visualização do fluxo">
            <button type="button" class="viz-tab ${state.vizMode === "graph" ? "active" : ""}" data-viz-mode="graph">
              ⬡ Grafo de Vínculos e Camadas
            </button>
            <button type="button" class="viz-tab ${state.vizMode === "sankey" ? "active" : ""}" data-viz-mode="sankey">
              ≋ Fluxo Proporcional (Sankey MED 2.0)
            </button>
          </div>
          <div class="viz-controls" id="viz-controls-slot"></div>
        </div>

        <div class="viz-explain-bar">
          <span id="viz-strength-hint"></span>
          <div class="viz-legend">
            <span class="leg-item"><i class="leg-swatch" style="background:#3b82f6"></i>Entrada / Origem</span>
            <span class="leg-item"><i class="leg-swatch" style="background:#dc2626"></i>Contestação MED / Salto Recente (&lt;30d)</span>
            <span class="leg-item"><i class="leg-swatch" style="background:#10b981"></i>Saldo Retido Preservável</span>
            <span class="leg-item"><i class="leg-swatch" style="background:#64748b"></i>Conta Antiga Estabelecida (&ge;90d)</span>
          </div>
        </div>

        <div class="viz-stage" id="viz-stage"></div>

        <div class="timeline-wrap">
          <div class="timeline-head">
            <div class="timeline-title">
              <span>⏱ Linha do Tempo Forense Sincronizada (24h)</span>
              <span class="small muted" style="font-weight:400">Clique em qualquer marcador para destacar a transferência na rede e no razão</span>
            </div>
          </div>
          <div id="timeline-stage"></div>
        </div>
      </section>

      <!-- 4. QUESITOS PERICIAIS PRÉ-RESPONDIDOS (Q1–Q6) -->
      <section class="panel-card">
        <div class="section-head">
          <div>
            <h3>Quesitos Periciais Pré-Respondidos (Roteiro do Analista)</h3>
            <div class="section-sub">Respostas preliminares fundamentadas em fatos brutos e métricas calculadas. Clique em "Correlacionar" para ver a prova visual ou marque os quesitos conferidos.</div>
          </div>
          <span class="epistemic-badge epistemic-calc">Síntese Assistida · 6 Quesitos</span>
        </div>
        <div class="quesitos-grid" id="quesitos-grid"></div>
      </section>

      <!-- 5. LIVRO-RAZÃO CONCRETO AUDITÁVEL -->
      <section class="panel-card">
        <div class="section-head">
          <div>
            <h3>Livro-Razão Auditável da Cadeia Transacional</h3>
            <div class="section-sub">Registros brutos das transferências diretas, saltos em cascata e relatos formais de vítimas (MED).</div>
          </div>
          <span class="epistemic-badge epistemic-fact">■ Dados Concretos</span>
        </div>
        <div class="ledger-toolbar" id="ledger-toolbar"></div>
        <div class="table-scroll" id="ledger-table-wrap"></div>
      </section>

      <!-- 6. MESA DE DECISÃO HUMANA, CASCATA MED 2.0, COMUNICAÇÃO E APRENDIZADO -->
      <section class="panel-card" id="decision-section"></section>
    `;

    $("#analysis-content").innerHTML = html;
    renderVizOnly();
    renderQuestionsSync();
    renderLedgerOnly();
    renderDecisionSection();
  }

  function renderVizOnly() {
    const ws = state.workspaces[state.currentAccount];
    if (!ws || !$("#viz-stage")) return;
    const isDark = state.theme === "dark";

    const directOriginsCount = ws.topology.nodes.filter((n) => n.layer === -1).length;
    if (state.vizMode === "graph") {
      $("#viz-strength-hint").innerHTML =
        `<strong>Ponto forte desta visão:</strong> evidencia a <em>estrutura de rede, idade cadastral de cada conta, contaminação a montante (-2 saltos) e pivoteamento por duplo clique</em>.`;
      $("#viz-controls-slot").innerHTML =
        directOriginsCount > 6
          ? `<label class="qcheck-label"><input type="checkbox" id="chk-group-origins" ${state.groupCleanOrigins ? "checked" : ""}> Agrupar ${directOriginsCount} origens sem MED</label>`
          : `<span class="small muted">Clique num nó para inspecionar · Duplo clique para pivotar</span>`;
      $("#viz-stage").innerHTML = window.SafeOneGraph.render(ws.topology, {
        focusId: ws.account_id,
        selectedNodeId: state.selectedNodeId,
        correlationFilter: state.correlationFilter,
        groupCleanOrigins: state.groupCleanOrigins,
        dark: isDark,
      });
    } else {
      $("#viz-strength-hint").innerHTML =
        `<strong>Ponto forte desta visão:</strong> evidencia a <em>proporção exata de volume financeiro (R$), diluição por camada e onde o saldo parou para bloqueio MED 2.0</em>.`;
      $("#viz-controls-slot").innerHTML = `<span class="small muted">Espessura 100% proporcional ao valor movimentado em R$</span>`;
      $("#viz-stage").innerHTML = window.SafeOneSankey.render(ws.topology.sankey, {
        score: ws.calculated_metrics.score,
        selectedNodeId: state.selectedNodeId,
        correlationFilter: state.correlationFilter,
        dark: isDark,
      });
    }

    $("#timeline-stage").innerHTML = window.SafeOneTimeline.render(ws.timeline, {
      correlationFilter: state.correlationFilter,
      dark: isDark,
    });
  }

  function renderQuestionsSync() {
    const ws = state.workspaces[state.currentAccount];
    const box = $("#quesitos-grid");
    if (!ws || !box) return;
    const checkedSet = state.validatedQuestionsByAcc[ws.account_id] || new Set();

    box.innerHTML = ws.forensic_questions
      .map((q) => {
        const key = `quesito:${q.id}`;
        const isCorr = state.correlationFilter?.key === key;
        const isChecked = checkedSet.has(q.id);
        return `
        <article class="qcard tone-${q.tone} ${isCorr ? "active-corr" : ""}">
          <div>
            <div class="qcard-top">
              <span class="qcard-code">${esc(q.id)} · ${esc(q.category)}</span>
              <span class="qcard-verdict ${q.tone}">${esc(q.verdict)}</span>
            </div>
            <div class="qcard-question">${esc(q.question)}</div>
            <div class="qcard-answer" style="margin-top:5px">${esc(q.pre_answer)}</div>
          </div>
          <div>
            <div class="qcard-bases">
              <span class="qbase-fact">■ Fato: ${esc(q.concrete_ref)}</span>
              <span class="qbase-calc">ƒ Cálculo: ${esc(q.calculated_ref)}</span>
            </div>
            <div class="qcard-actions" style="margin-top:7px">
              <button type="button" class="btn-link-corr" data-corr-quesito="${esc(q.id)}">
                ${isCorr ? "✓ Destacado no fluxo" : "⌖ Correlacionar no fluxo"}
              </button>
              <label class="qcheck-label">
                <input type="checkbox" data-validate-q="${esc(q.id)}" ${isChecked ? "checked" : ""}>
                Conferido
              </label>
            </div>
          </div>
        </article>`;
      })
      .join("");
  }

  function renderLedgerOnly() {
    const ws = state.workspaces[state.currentAccount];
    const tb = $("#ledger-toolbar");
    const wrap = $("#ledger-table-wrap");
    if (!ws || !tb || !wrap) return;

    const allTxs = ws.concrete_facts.transactions;
    const disputes = ws.concrete_facts.disputes;

    tb.innerHTML = `
      <div class="filter-pills">
        <button type="button" class="fpill ${state.ledgerTab === "txs" && state.ledgerFilter === "all" ? "active" : ""}" data-ledger-filter="all">Todas (${allTxs.length})</button>
        <button type="button" class="fpill ${state.ledgerTab === "txs" && state.ledgerFilter === "in" ? "active" : ""}" data-ledger-filter="in">Entradas (${allTxs.filter((t) => t.hop_level < 0).length})</button>
        <button type="button" class="fpill ${state.ledgerTab === "txs" && state.ledgerFilter === "hop1" ? "active" : ""}" data-ledger-filter="hop1">1º Salto (${allTxs.filter((t) => t.hop_level === 1).length})</button>
        <button type="button" class="fpill ${state.ledgerTab === "txs" && state.ledgerFilter === "hop2" ? "active" : ""}" data-ledger-filter="hop2">Cascata 2º+ Salto (${allTxs.filter((t) => t.hop_level >= 2).length})</button>
        <button type="button" class="fpill ${state.ledgerTab === "disputes" ? "active" : ""}" data-ledger-tab="disputes">⚑ Relatos MED (${disputes.length})</button>
      </div>
      <span class="small muted">Clique numa linha para localizar no grafo e na linha do tempo</span>
    `;

    if (state.ledgerTab === "disputes") {
      if (!disputes.length) {
        wrap.innerHTML = `<div class="loading-box" style="padding:22px"><p>Nenhuma contestação MED direta ou em saltos anteriores desta rede.</p></div>`;
        return;
      }
      wrap.innerHTML = `
        <table class="forensic-table">
          <thead>
            <tr>
              <th>Transação</th>
              <th>Vítima / Banco Origem</th>
              <th>Conta Recebedora</th>
              <th>Relato da Vítima</th>
              <th>Reação após Pix</th>
              <th class="num">Valor Contestado</th>
            </tr>
          </thead>
          <tbody>
            ${disputes
              .map(
                (d) => `
              <tr class="row-disputed" data-tx-select="${esc(d.transaction_id)}" data-node-select="${esc(d.src_account_id)}">
                <td class="mono">${esc(d.transaction_id)}</td>
                <td><strong>${esc(d.src_account_id)}</strong> · ${esc(d.src_holder)}<div class="small muted">${esc(d.src_institution)}</div></td>
                <td class="mono">${esc(d.dst_account_id)} ${d.is_direct ? "" : '<span class="mini-tag tag-disp">A Montante</span>'}</td>
                <td>${esc(d.reason)}</td>
                <td class="mono">${d.victim_reaction_minutes !== null ? `+${d.victim_reaction_minutes} min` : "—"}</td>
                <td class="num"><strong>${BRL.format(d.amount)}</strong></td>
              </tr>`
              )
              .join("")}
          </tbody>
        </table>`;
      return;
    }

    const filtered = allTxs.filter((t) => {
      if (state.ledgerFilter === "in") return t.hop_level < 0;
      if (state.ledgerFilter === "hop1") return t.hop_level === 1;
      if (state.ledgerFilter === "hop2") return t.hop_level >= 2;
      return true;
    });

    if (!filtered.length) {
      wrap.innerHTML = `<div class="loading-box" style="padding:22px"><p>Nenhum registro para o filtro selecionado.</p></div>`;
      return;
    }

    const cf = state.correlationFilter;
    wrap.innerHTML = `
      <table class="forensic-table">
        <thead>
          <tr>
            <th>TX ID</th>
            <th>Horário</th>
            <th>Camada</th>
            <th>Origem</th>
            <th>Destino</th>
            <th>Canal</th>
            <th class="num">Valor</th>
            <th>Situação</th>
          </tr>
        </thead>
        <tbody>
          ${filtered
            .map((t) => {
              const isHi =
                (cf?.type === "tx" && cf.value === t.tx_id) ||
                (cf?.type === "disputed" && t.disputed) ||
                (cf?.type === "account" && (t.src_account_id === cf.value || t.dst_account_id === cf.value));
              const hopCls = t.hop_level < 0 ? "hop-in" : t.hop_level === 1 ? "hop-out1" : "hop-out2";
              const counterNode = t.src_account_id === ws.account_id ? t.dst_account_id : t.src_account_id;
              return `
              <tr class="${t.disputed ? "row-disputed" : ""} ${isHi ? "row-highlighted" : ""}" data-tx-select="${esc(t.tx_id)}" data-node-select="${esc(counterNode)}">
                <td class="mono">${esc(t.tx_id)}</td>
                <td class="mono">${fmtTime(t.at)} <span class="muted">(-${t.minutes_ago}m)</span></td>
                <td><span class="hop-badge ${hopCls}">${esc(t.direction_label)}</span></td>
                <td>
                  <span class="mono">${esc(t.src_account_id)}</span>
                  <div class="small muted">${esc(t.src_institution)} · ${t.src_age_days}d</div>
                </td>
                <td>
                  <span class="mono">${esc(t.dst_account_id)}</span>
                  <div class="small muted">${esc(t.dst_institution)} · <strong style="color:${t.dst_age_days < 30 ? "var(--red-600)" : "inherit"}">${t.dst_age_days}d</strong></div>
                </td>
                <td class="mono">${esc(t.channel)}</td>
                <td class="num"><strong>${BRL.format(t.amount)}</strong></td>
                <td>${t.disputed ? `<span class="mini-tag tag-disp" title="${esc(t.dispute_reason)}">⚑ Contestada MED</span>` : `<span class="muted small">Liquidada</span>`}</td>
              </tr>`;
            })
            .join("")}
        </tbody>
      </table>`;
  }

  function renderDecisionSection() {
    const ws = state.workspaces[state.currentAccount];
    const sec = $("#decision-section");
    if (!ws || !sec) return;

    const desk = ws.decision_desk;
    const casc = ws.calculated_metrics.cascade_recovery;
    const recMeta = REC_META[desk.recommendation] || { label: desk.recommendation, tone: "neutral" };
    const selSet = state.selectedActionsByAcc[ws.account_id] || new Set();
    const totalIn = ws.concrete_facts.ledger_summary_24h.inbound_total || 1;

    // Barra visual de onde parou o dinheiro (MED 1.0 vs Saltos MED 2.0 vs Estabelecida)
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
        return `<div class="cbar-seg" style="width:${pct.toFixed(1)}%;background:${col}" title="${esc(`${l.account_id} (${l.layer_label}): ${BRL.format(l.retained_amount)} (${l.share_of_inflow_pct}%)`)}"></div>`;
      })
      .join("");

    const cascadeHeader =
      casc.layers.length > 0
        ? `
      <div class="cascade-bar-box">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px">
          <span class="small"><strong>Mapa de Retenção por Camada (MED 2.0):</strong> onde estão os recursos recebidos agora</span>
          <span class="mono small">Bloqueável em Cascata: <strong style="color:var(--green-600)">${BRL.format(casc.med2_cascade_amount)}</strong> (${NUM.format(casc.med2_share_pct)}%)</span>
        </div>
        <div class="cascade-bar-track">${segs}</div>
        <div style="display:flex;flex-wrap:wrap;gap:12px;font-size:11px;color:var(--text-secondary)">
          ${casc.layers
            .filter((l) => l.retained_amount > 0)
            .map(
              (l) =>
                `<span><strong class="mono">${esc(l.account_id)}</strong> (${esc(l.layer_label)}, ${l.age_days}d): <strong>${BRL.format(l.retained_amount)}</strong></span>`
            )
            .join(" · ")}
        </div>
      </div>`
        : "";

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
          <div style="font-size:12.5px;color:var(--text-secondary)">
            <strong>Fundamentação do Agente de Decisão:</strong> ${esc(desk.justification)}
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
                    <tr data-node-select="${esc(a.type === "bloquear_conta" ? a.target : "")}">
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
              <strong>Simulador de Execução Selecionada (${selSet.size} de ${desk.proposed_actions.length} ações):</strong>
              <span class="small" style="margin-left:6px">Nenhuma conta é bloqueada sem sua assinatura humana.</span>
            </div>
            <div class="mono" style="font-size:12.5px">
              Saldo Bloqueado: <strong style="color:var(--green-600)">${BRL.format(selectedPreserved)}</strong> ·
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
            <span class="small muted">🔒 Governança SafeOne: ações nascem <code>propostas</code> e exigem alçada humana.</span>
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
                ${ok ? ` · Bloqueado em cascata: <strong>${BRL.format(savedDecision.amount_preserved_cascade)}</strong> · Devoluções MED: <strong>${BRL.format(savedDecision.amount_requested_back)}</strong>` : ""}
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
      <div class="section-head">
        <div>
          <h3>Mesa de Decisão Humana, Bloqueio em Cascata e Aprendizado</h3>
          <div class="section-sub">Recomendação automática: <strong>${esc(recMeta.label)}</strong></div>
        </div>
        <span class="typology-pill ${recMeta.tone}">${esc(recMeta.label)}</span>
      </div>
      ${cascadeHeader}
      ${bodyHtml}
    `;
  }

  // ------------------------------------------------------------------ Renderização: Zona 03 (Inspetor Contextual + Sinais)
  function renderInspector() {
    const ws = state.workspaces[state.currentAccount];
    const box = $("#inspector-content");
    if (!ws || !box) return;

    const selId = state.selectedNodeId || ws.account_id;
    const node = ws.topology.nodes.find((n) => n.account_id === selId) || ws.topology.nodes.find((n) => n.account_id === ws.account_id);
    const isFocus = node.account_id === ws.account_id;

    // Arestas conectando o nó selecionado na cadeia visível
    const relEdges = ws.topology.edges.filter((e) => e.source === node.account_id || e.target === node.account_id);
    const totIn = node.inbound_24h;
    const totRet = node.retained_24h;
    const retPct = totIn > 0 ? Math.min(100, Math.round((100 * totRet) / totIn)) : 0;

    box.innerHTML = `
      <!-- CARTÃO DO NÓ SELECIONADO -->
      <div class="inspector-card">
        <div class="insp-title-row">
          <span class="insp-acc-id">${esc(node.account_id)}</span>
          <span class="mini-tag ${node.age_days < 30 ? "tag-disp" : ""}">${node.age_days} dias</span>
        </div>
        <div class="small" style="font-weight:600;margin-top:2px">${esc(node.holder)} (${esc(node.holder_type)})</div>
        <div class="small muted">${esc(node.role_label)}</div>

        <dl class="insp-kv">
          <dt>Instituição</dt>
          <dd>${esc(node.institution_name)}</dd>
          <dt>Abertura (Fato)</dt>
          <dd class="mono">${fmtDateShort(node.opened_at)}</dd>
          <dt>Entradas Totais (24h)</dt>
          <dd class="mono val-in">${BRL.format(node.inbound_24h)}</dd>
          <dt>Saídas Totais (24h)</dt>
          <dd class="mono ${node.outbound_24h > 0 ? "val-out" : ""}">${BRL.format(node.outbound_24h)}</dd>
          <dt>Saldo Retido (24h)</dt>
          <dd class="mono val-keep">${BRL.format(node.retained_24h)}</dd>
          ${node.cascade_received > 0 ? `
            <dt>Rastro Recebido</dt>
            <dd class="mono">${BRL.format(node.cascade_received)}</dd>
            <dt>Preservável MED 2.0</dt>
            <dd class="mono val-keep">${BRL.format(node.cascade_retained)}</dd>
          ` : ""}
        </dl>

        ${totIn > 0 ? `
          <div class="retention-mini-bar" title="${retPct}% retido na conta vs ${100 - retPct}% repassado">
            <div style="width:${retPct}%;background:#10b981"></div>
            <div style="width:${100 - retPct}%;background:#ef4444"></div>
          </div>
          <div class="small muted" style="display:flex;justify-content:space-between">
            <span>Retido: ${retPct}%</span>
            <span>Saída: ${100 - retPct}%</span>
          </div>
        ` : ""}

        ${relEdges.length ? `
          <div style="margin-top:10px;padding-top:8px;border-top:1px dashed var(--border-subtle)">
            <div class="shortcuts-title">Vínculos Diretos Visíveis (${relEdges.length})</div>
            ${relEdges
              .slice(0, 5)
              .map(
                (e) => `
              <div class="small" style="display:flex;justify-content:space-between;margin-top:3px">
                <span class="mono">${esc(e.source)} → ${esc(e.target)}</span>
                <strong class="mono">${BRL.format(e.total_amount)}</strong>
              </div>`
              )
              .join("")}
          </div>
        ` : ""}

        <div style="margin-top:11px;display:flex;gap:6px">
          <button type="button" class="btn-link-corr" style="flex:1" data-corr-node="${esc(node.account_id)}">
            ⌖ Destacar vínculos
          </button>
          ${!isFocus ? `
            <button type="button" class="btn btn-primary" style="flex:1.2;padding:5px 9px;font-size:11.5px;justify-content:center" data-pivot-account="${esc(node.account_id)}">
              Investigar Conta ➔
            </button>
          ` : ""}
        </div>
      </div>

      <!-- DECOMPOSIÇÃO EXPLICÁVEL DOS 5 SINAIS DA CONTA EM FOCO -->
      <div class="inspector-card" id="inspector-signals-card">
        <div style="display:flex;justify-content:space-between;align-items:center">
          <span class="shortcuts-title" style="margin:0">Decomposição do Score (${esc(ws.account_id)})</span>
          <span class="epistemic-badge epistemic-calc">ƒ Sentinela</span>
        </div>
        <div class="small muted" style="margin-top:3px">Clique em um sinal para destacar suas evidências na bancada:</div>
        <div id="inspector-signals-list"></div>
      </div>
    `;

    renderInspectorSignalsSync();
  }

  function renderInspectorSignalsSync() {
    const ws = state.workspaces[state.currentAccount];
    const list = $("#inspector-signals-list");
    if (!ws || !list) return;

    list.innerHTML = ws.calculated_metrics.signals
      .map((s) => {
        const key = `signal:${s.name}`;
        const isCorr = state.correlationFilter?.key === key;
        const pct = Math.round(s.value * 100);
        const barCol = s.value >= 0.75 ? "#dc2626" : s.value >= 0.4 ? "#d97706" : s.value > 0 ? "#3b82f6" : "#94a3b8";
        return `
        <button type="button" class="signal-item ${isCorr ? "active-corr" : ""}" data-corr-signal="${esc(s.name)}">
          <div class="signal-row1">
            <span>${esc(s.label)}</span>
            <span class="signal-pts">+${NUM.format(s.points_contribution)} pts</span>
          </div>
          <div class="signal-meter"><span style="width:${pct}%;background:${barCol}"></span></div>
          <div class="signal-ev">${esc(s.evidence)} <span class="mono">(peso ${NUM.format(s.weight)})</span></div>
        </button>`;
      })
      .join("");
  }

  // ------------------------------------------------------------------ Ações de Decisão, Avisos e Feedback
  function generateTechnicalDraft() {
    const ws = state.workspaces[state.currentAccount];
    if (!ws) return;
    const checked = state.validatedQuestionsByAcc[ws.account_id] || new Set();
    const qs = checked.size
      ? ws.forensic_questions.filter((q) => checked.has(q.id))
      : ws.forensic_questions.filter((q) => q.tone === "risk" || q.tone === "safe").slice(0, 4);

    const summary = qs.map((q) => `[${q.id} ${q.verdict}] ${q.pre_answer}`).join(" ");
    const area = $("#analyst-note-input");
    if (area) {
      area.value = summary;
      state.draftNotesByAcc[ws.account_id] = summary;
      toast("Minuta técnica preenchida com base nos quesitos periciais.");
    }
  }

  async function submitDecision(approve) {
    const aid = state.currentAccount;
    const ws = state.workspaces[aid];
    const nameInput = $("#analyst-name-input");
    const noteInput = $("#analyst-note-input");
    const analyst = nameInput?.value.trim() || "";
    const note = noteInput?.value.trim() || "";

    if (!analyst) {
      nameInput?.focus();
      toast("Informe o nome do analista responsável para assinar a decisão.");
      return;
    }
    analystStore.set(analyst);
    state.draftNotesByAcc[aid] = note;

    const selSet = state.selectedActionsByAcc[aid] || new Set();
    const chosen = ws.decision_desk.proposed_actions.filter((a) => selSet.has(a.action_id));

    const confirmed = await showModal(
      approve
        ? {
            title: `Confirmar execução de ${chosen.length} ação(ões) em ${ws.case_id}?`,
            html: `
              <p>Assinatura humana de <strong>${esc(analyst)}</strong>:</p>
              <ul style="padding-left:18px;margin:8px 0">
                ${chosen.map((a) => `<li><strong>${esc(a.action_id)}</strong> — ${esc(a.label)}</li>`).join("")}
              </ul>
              ${note ? `<p class="small muted"><strong>Nota técnica:</strong> "${esc(note)}"</p>` : ""}
            `,
            okText: "Assinar e Executar",
            okClass: "btn-primary",
          }
        : {
            title: `Rejeitar ${ws.case_id} e descartar ações?`,
            html: `<p>Nenhuma conta será bloqueada e nenhuma devolução será disparada. O descarte ficará auditado em nome de <strong>${esc(analyst)}</strong>.</p>`,
            okText: "Confirmar Rejeição",
            okClass: "btn-danger",
          }
    );
    if (!confirmed) return;

    try {
      await api(`/api/accounts/${aid}/decision`, {
        method: "POST",
        body: JSON.stringify({
          approved: approve,
          analyst_name: analyst,
          selected_action_ids: [...selSet],
          technical_note: note,
          validated_questions: [...(state.validatedQuestionsByAcc[aid] || [])],
        }),
      });
      toast(approve ? "Decisão registrada e bloqueios executados." : "Caso rejeitado com sucesso.");
      state.overview = await api("/api/overview");
      state.workspaces[aid] = await api(`/api/accounts/${aid}/workspace`);
      renderGlobalKpis();
      renderQueue();
      renderDecisionSection();
    } catch (err) {
      toast(err.message);
    }
  }

  async function triggerNotices() {
    const aid = state.currentAccount;
    try {
      await api(`/api/accounts/${aid}/notifications`, { method: "POST" });
      state.workspaces[aid] = await api(`/api/accounts/${aid}/workspace`);
      renderDecisionSection();
      toast("Avisos institucionais redigidos para titular e vítimas.");
    } catch (err) {
      toast(err.message);
    }
  }

  async function submitFeedback(wasFraud) {
    const aid = state.currentAccount;
    try {
      await api(`/api/accounts/${aid}/feedback`, {
        method: "POST",
        body: JSON.stringify({
          was_fraud: wasFraud,
          analyst_name: analystStore.get(),
        }),
      });
      state.workspaces[aid] = await api(`/api/accounts/${aid}/workspace`);
      state.overview = await api("/api/overview");
      renderGlobalKpis();
      renderQueue();
      renderDecisionSection();
      toast("Feedback registrado e pesos dos sinais recalibrados.");
    } catch (err) {
      toast(err.message);
    }
  }

  // ------------------------------------------------------------------ Copiloto SafeOne (watsonx Orchestrate)
  function renderAgentPrompts() {
    const aid = state.currentAccount || "ACC-900001";
    $("#agent-focus-acc").textContent = aid;
    const prompts = [
      { title: "Investigar rastro completo", text: `Investigue a conta ${aid} e mostre de onde veio e para onde foi o dinheiro.` },
      { title: "Gerar dossiê e ações propostas", text: `Monte o dossiê completo do caso da conta ${aid} com evidências e ações propostas.` },
      { title: "Explicar sinais do score", text: `Qual é o score de risco da conta ${aid} e quais sinais pesaram no cálculo?` },
      { title: "Varrer atividade recente", text: `Faça uma varredura das transferências recentes e liste os casos suspeitos.` },
    ];
    $("#agent-prompt-cards").innerHTML = prompts
      .map(
        (p) => `
        <div class="prompt-card">
          <div>
            <div style="font-weight:600;font-size:12px">${esc(p.title)}</div>
            <div class="small muted mono">${esc(p.text)}</div>
          </div>
          <button type="button" class="btn-link-corr" data-copy-prompt="${esc(p.text)}">Copiar</button>
        </div>`
      )
      .join("");
  }

  function openAgentDrawer() {
    $("#agent-backdrop").hidden = false;
    $("#agent-drawer").hidden = false;
    renderAgentPrompts();

    const cfg = window.SAFEONE_WXO || {};
    const statusBox = $("#wxo-status-box");
    if (!cfg.orchestrationID || !cfg.hostURL || !cfg.agentId) {
      statusBox.innerHTML = `
        <strong>Webchat externo não configurado localmente.</strong>
        <p style="margin:6px 0 0">Para embutir o chat ao vivo do <code>watsonx Orchestrate</code> aqui dentro, preencha <code>console/static/config.js</code> com as credenciais retornadas por:<br>
        <code>orchestrate channels webchat embed --agent-name safeone --env live</code></p>`;
      return;
    }

    statusBox.innerHTML = `<span style="color:var(--green-600);font-weight:600">● Conectado ao watsonx Orchestrate</span>`;
    if (!window.wxoLoader) {
      window.wxOConfiguration = {
        orchestrationID: cfg.orchestrationID,
        hostURL: cfg.hostURL,
        rootElementID: "wxo-chat-root",
        deploymentPlatform: cfg.deploymentPlatform || "ibmcloud",
        crn: cfg.crn,
        chatOptions: { agentId: cfg.agentId, agentEnvironmentId: cfg.agentEnvironmentId },
      };
      const sc = document.createElement("script");
      sc.src = `${cfg.hostURL}/wxochat/wxoLoader.js?embed=true`;
      sc.addEventListener("load", () => window.wxoLoader?.init());
      sc.addEventListener("error", () => {
        statusBox.textContent = "Não foi possível carregar o script do watsonx Orchestrate.";
      });
      document.head.appendChild(sc);
    }
  }

  function closeAgentDrawer() {
    $("#agent-backdrop").hidden = true;
    $("#agent-drawer").hidden = true;
  }

  // ------------------------------------------------------------------ Delegação Global de Eventos
  document.addEventListener("click", (ev) => {
    const t = ev.target;

    // Abas da Zona 01 (Fila vs Consulta Livre)
    const qtab = t.closest("[data-qtab]");
    if (qtab) {
      state.queryTab = qtab.dataset.qtab;
      $$(".qtab").forEach((b) => {
        const on = b.dataset.qtab === state.queryTab;
        b.classList.toggle("active", on);
        b.setAttribute("aria-selected", String(on));
      });
      $("#panel-queue").hidden = state.queryTab !== "queue";
      $("#panel-search").hidden = state.queryTab !== "search";
      if (state.queryTab === "search" && !state.dirData) loadDirectory();
      return;
    }

    // Filtros da Consulta Livre
    const dirFilter = t.closest("[data-dir-filter]");
    if (dirFilter) {
      state.dirFilter = dirFilter.dataset.dirFilter;
      $$("[data-dir-filter]").forEach((b) => b.classList.toggle("active", b.dataset.dirFilter === state.dirFilter));
      loadDirectory();
      return;
    }

    // Abrir conta a partir da fila / consulta / atalhos
    const openBtn = t.closest("[data-open-account]");
    if (openBtn) {
      openWorkspace(openBtn.dataset.openAccount, { resetTrail: true });
      return;
    }

    // Pivotar conta adicionando à trilha de investigação
    const pivotBtn = t.closest("[data-pivot-account]");
    if (pivotBtn) {
      openWorkspace(pivotBtn.dataset.pivotAccount, { fromPivot: true });
      return;
    }

    // Navegar na trilha (Breadcrumb)
    const crumbBtn = t.closest("[data-crumb-account]");
    if (crumbBtn) {
      openWorkspace(crumbBtn.dataset.crumbAccount, { fromPivot: true });
      return;
    }

    // Alternar modo de visualização (Grafo <-> Sankey)
    const vizBtn = t.closest("[data-viz-mode]");
    if (vizBtn) {
      state.vizMode = vizBtn.dataset.vizMode;
      $$(".viz-tab").forEach((b) => b.classList.toggle("active", b.dataset.vizMode === state.vizMode));
      renderVizOnly();
      return;
    }

    // Expandir grupo de origens no Grafo
    if (t.closest("[data-expand-origins]")) {
      state.groupCleanOrigins = false;
      renderVizOnly();
      return;
    }

    // Selecionar transação específica (Timeline / Tabela / Aresta)
    const txSel = t.closest("[data-tx-select]");
    if (txSel && !t.matches('input[type="checkbox"]')) {
      const txId = txSel.dataset.txSelect;
      const ws = state.workspaces[state.currentAccount];
      const txObj = ws?.concrete_facts.transactions.find((x) => x.tx_id === txId);
      const nodeAttr = txSel.dataset.nodeSelect;
      if (nodeAttr) {
        state.selectedNodeId = nodeAttr;
        renderInspector();
      }
      if (txObj) {
        setCorrelationFilter({
          key: `tx:${txId}`,
          type: "tx",
          value: txId,
          src: txObj.src_account_id,
          dst: txObj.dst_account_id,
          label: `Transação ${txId} (${BRL.format(txObj.amount)})`,
        });
      }
      return;
    }

    // Selecionar nó (Grafo / Sankey / Ação)
    const nodeSel = t.closest("[data-node-select]");
    if (nodeSel && nodeSel.dataset.nodeSelect && !t.matches('input[type="checkbox"]')) {
      state.selectedNodeId = nodeSel.dataset.nodeSelect;
      renderInspector();
      renderVizOnly();
      return;
    }

    // Correlação por Quesito Pericial
    const corrQ = t.closest("[data-corr-quesito]");
    if (corrQ) {
      const ws = state.workspaces[state.currentAccount];
      const q = ws?.forensic_questions.find((x) => x.id === corrQ.dataset.corrQuesito);
      if (q) {
        setCorrelationFilter({
          key: `quesito:${q.id}`,
          type: q.correlation_filter,
          value: q.id,
          label: `${q.id} · ${q.category}`,
        });
      }
      return;
    }

    // Correlação por Sinal do Sentinela
    const corrSig = t.closest("[data-corr-signal]");
    if (corrSig) {
      const ws = state.workspaces[state.currentAccount];
      const sig = ws?.calculated_metrics.signals.find((x) => x.name === corrSig.dataset.corrSignal);
      if (sig) {
        setCorrelationFilter({
          key: `signal:${sig.name}`,
          type: sig.correlation_filter,
          value: sig.name,
          label: `Sinal: ${sig.label}`,
        });
      }
      return;
    }

    // Correlação direta por conta no Inspetor
    const corrNode = t.closest("[data-corr-node]");
    if (corrNode) {
      const nid = corrNode.dataset.corrNode;
      setCorrelationFilter({
        key: `acc:${nid}`,
        type: "account",
        value: nid,
        label: `Vínculos de ${nid}`,
      });
      return;
    }

    // Filtros do Livro-Razão
    const lf = t.closest("[data-ledger-filter]");
    if (lf) {
      state.ledgerTab = "txs";
      state.ledgerFilter = lf.dataset.ledgerFilter;
      renderLedgerOnly();
      return;
    }
    const lt = t.closest("[data-ledger-tab]");
    if (lt) {
      state.ledgerTab = lt.dataset.ledgerTab;
      renderLedgerOnly();
      return;
    }

    // Gerar minuta automática de nota técnica
    if (t.closest("#btn-autodraft-note")) {
      generateTechnicalDraft();
      return;
    }

    // Submeter decisão (Aprovar / Rejeitar)
    const decBtn = t.closest("[data-submit-decision]");
    if (decBtn) {
      submitDecision(decBtn.dataset.submitDecision === "approve");
      return;
    }

    // Disparar avisos institucionais
    if (t.closest("#btn-trigger-notices")) {
      triggerNotices();
      return;
    }

    // Copiar avisos
    if (t.closest("#btn-copy-notices")) {
      const txt = state.workspaces[state.currentAccount]?.decision_desk.notifications?.display_text || "";
      navigator.clipboard?.writeText(txt).then(() => toast("Avisos copiados para a área de transferência."));
      return;
    }

    // Registrar feedback de aprendizado
    const fbkBtn = t.closest("[data-submit-feedback]");
    if (fbkBtn) {
      submitFeedback(fbkBtn.dataset.submitFeedback === "fraud");
      return;
    }

    // Copiar prompt do Agente SafeOne
    const cpPrompt = t.closest("[data-copy-prompt]");
    if (cpPrompt) {
      navigator.clipboard?.writeText(cpPrompt.dataset.copyPrompt).then(() => toast("Comando copiado para enviar ao Agente SafeOne."));
      return;
    }
  });

  // Duplo clique num nó do Grafo/Sankey pivota imediatamente para aquela conta
  document.addEventListener("dblclick", (ev) => {
    const piv = ev.target.closest("[data-node-dblpivot]");
    if (piv && piv.dataset.nodeDblpivot && piv.dataset.nodeDblpivot !== state.currentAccount) {
      openWorkspace(piv.dataset.nodeDblpivot, { fromPivot: true });
    }
  });

  // Checkboxes (Agrupar origens, Validar quesitos, Selecionar ações granulares)
  document.addEventListener("change", (ev) => {
    const t = ev.target;
    if (t.id === "chk-group-origins") {
      state.groupCleanOrigins = t.checked;
      renderVizOnly();
      return;
    }
    if (t.dataset.validateQ) {
      const set = state.validatedQuestionsByAcc[state.currentAccount] || (state.validatedQuestionsByAcc[state.currentAccount] = new Set());
      if (t.checked) set.add(t.dataset.validateQ);
      else set.delete(t.dataset.validateQ);
      return;
    }
    if (t.dataset.toggleAction) {
      const set = state.selectedActionsByAcc[state.currentAccount];
      if (!set) return;
      if (t.checked) set.add(t.dataset.toggleAction);
      else set.delete(t.dataset.toggleAction);
      const noteEl = $("#analyst-note-input");
      if (noteEl) state.draftNotesByAcc[state.currentAccount] = noteEl.value;
      renderDecisionSection();
    }
  });

  // Busca em tempo real na Consulta Livre
  let searchTimer = null;
  $("#dir-search-input").addEventListener("input", (ev) => {
    state.dirQuery = ev.target.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(loadDirectory, 180);
  });

  // Botões da Topbar & Gaveta
  $("#btn-clear-correlation").addEventListener("click", () => setCorrelationFilter(null));
  $("#btn-theme").addEventListener("click", () => applyTheme(state.theme === "dark" ? "light" : "dark"));
  $("#btn-open-agent").addEventListener("click", openAgentDrawer);
  $("#btn-close-agent").addEventListener("click", closeAgentDrawer);
  $("#agent-backdrop").addEventListener("click", closeAgentDrawer);
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && !$("#agent-drawer").hidden) closeAgentDrawer();
  });

  $("#btn-legend-epistemic").addEventListener("click", () => {
    showModal({
      title: "Arquitetura Epistemológica: Fato Bruto vs. Cálculo Pericial",
      html: `
        <p>Em investigações de PLD e fraudes bancárias, misturar registros contábeis brutos com inferências algorítmicas prejudica a auditabilidade jurídica do dossiê. Por isso, a bancada separa visualmente:</p>
        <div style="padding:9px 11px;border-radius:6px;background:var(--bg-subtle);border:1px solid var(--border-subtle);margin-bottom:10px">
          <span class="epistemic-badge epistemic-fact">■ Dados Concretos (Fatos do Ledger)</span>
          <p style="margin:6px 0 0;font-size:12px">Valores exatos transferidos, datas/horários UTC, códigos de instituição, data de abertura da conta e relatos formais de vítimas no MED. Não dependem de modelo nem de parâmetros.</p>
        </div>
        <div style="padding:9px 11px;border-radius:6px;background:var(--bg-calc);border:1px solid var(--border-calc)">
          <span class="epistemic-badge epistemic-calc">ƒ Dados Calculados (Inferências Periciais)</span>
          <p style="margin:6px 0 0;font-size:12px">Score ponderado (Sentinela), Dwell Time FIFO, Coeficiente de Variação das entradas (CV%), propagação de contaminação a montante e estimativa de saldo preservável em cascata (MED 2.0 / regra LIBR). Sempre acompanhados da fórmula em <code>ƒ(x)</code>.</p>
        </div>
      `,
      okText: "Entendido",
      showCancel: false,
    });
  });

  $("#btn-rescan").addEventListener("click", async () => {
    try {
      await api("/api/reset", { method: "POST" });
      state.workspaces = {};
      state.selectedActionsByAcc = {};
      state.validatedQuestionsByAcc = {};
      state.draftNotesByAcc = {};
      await loadOverview(true);
      toast("Sessão reiniciada e nova varredura concluída.");
    } catch (err) {
      toast(err.message);
    }
  });

  // Restaura tema preferido e carrega a bancada
  try {
    const savedTheme = localStorage.getItem("safeone.theme");
    if (savedTheme === "dark") applyTheme("dark");
  } catch {
    /* ignore */
  }
  loadOverview(true);
})();
