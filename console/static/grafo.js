(function () {
  "use strict";
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const aiLoadingDots = '<span class="ai-loading-dots" aria-hidden="true"><span></span><span></span><span></span></span>';
  function cleanDecisionText(text) {
    return String(text || "").split(/\r?\n/).map((line) => line
      .replace(/\s*\((?:(?:só|somente|apenas)\s+serão\s+executadas?\s+(?:com|após|mediante)\s+(?:a\s+)?|(?:só|somente|apenas)\s+para\s+)(?:aprovação|autorização)[^)]*\)/gi, "")
      .replace(/\*\*\s*força(?:\s+do\s+sinal)?\s*:\s*\d+(?:[.,]\d+)?\s*%\s*\*\*/gi, "")
      .replace(/\*\*\s*força(?:\s+do\s+sinal)?\s*:?\s*\*\*\s*:?\s*\d+(?:[.,]\d+)?\s*%/gi, "")
      .replace(/\bforça(?:\s+do\s+sinal)?\s*:\s*\d+(?:[.,]\d+)?\s*%/gi, "")
      .replace(/\s*·\s*(?=\s*$)/g, "").trimEnd()).filter((line) => {
      const plain = line.replace(/[*_#]/g, "").trim();
      const isRequest = /^(?:analista[, :]\s*)?(?:aguardando|aguardo|aguardamos|aguarda(?:m)?|esperando|espero|esperamos|solicitamos|solicito|por favor|você|voce|aprova|rejeita|deseja|confirme|autorize|valide|revise)\b/i.test(plain) && /aprova|rejei|autoriza|valida|decis|ações|caso/i.test(plain);
      return !isRequest && !/^(?:as )?ações acima aguardam autorização humana[.!]?$/i.test(plain);
    }).join("\n").replace(/\n{3,}/g, "\n\n").trim();
  }
  function renderReportMarkdown(text) {
    const lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
    const inline = (value) => esc(value).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/__(.+?)__/g, "<strong>$1</strong>");
    const out = [];
    let list = false;
    const closeList = () => { if (list) { out.push("</ul>"); list = false; } };
    for (let i = 0; i < lines.length; i++) {
      const line = cleanDecisionText(lines[i].replace(/[█▓▒░▉▊▋▌▍▎▏■□]{2,}/g, "")).trim();
      if (!line) { closeList(); continue; }
      if (!cleanDecisionText(line)) { closeList(); continue; }
      let separatorIndex = i + 1;
      while (separatorIndex < lines.length && !lines[separatorIndex].trim()) separatorIndex++;
      if (/^\|/.test(line) && separatorIndex < lines.length && /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(lines[separatorIndex])) {
        closeList();
        const cells = (row) => row.replace(/^\||\|$/g, "").split("|").map((cell) => cell.trim());
        const allHeaders = cells(line);
        const included = allHeaders.map((cell, index) => ({ cell, index })).filter(({ cell }) => !/^(?:força|força do sinal|intensidade|intensidade do sinal)$/i.test(cell.replace(/[*_`]/g, "").trim()));
        const header = included.map(({ cell }) => inline(cell)); i = separatorIndex;
        let table = `<table><thead><tr>${header.map((cell) => `<th>${cell}</th>`).join("")}</tr></thead><tbody>`;
        while (i + 1 < lines.length) {
          let next = i + 1;
          while (next < lines.length && !lines[next].trim()) next++;
          if (next >= lines.length || !/^\s*\|/.test(lines[next])) break;
          i = next; const row = cells(cleanDecisionText(lines[i]).trim());
          table += `<tr>${included.map(({ index }) => `<td>${inline(row[index] || "")}</td>`).join("")}</tr>`;
        }
        out.push(`${table}</tbody></table>`); continue;
      }
      const heading = line.match(/^#{1,6}\s+(.+)$/);
      if (heading && /^(?:contenção e preservação|recuperação med)$/i.test(heading[1].replace(/[*_]/g, "").trim())) { closeList(); continue; }
      if (heading) { closeList(); out.push(`<h4>${inline(heading[1])}</h4>`); continue; }
      const boldHeading = line.match(/^\*\*(Dossiê do caso[^*]*|Evidências(?: identificadas)?|Rastro do dinheiro|Para onde foi o dinheiro que entrou|Conclusão(?: da investigação)?)\*\*\s*$/i);
      if (boldHeading) { closeList(); out.push(`<h4>${inline(boldHeading[1])}</h4>`); continue; }
      if (/^(?:Dossiê do caso\b|Evidências(?: identificadas)?\s*$|Rastro(?:reamento)? do dinheiro\s*$|Para onde foi o dinheiro que entrou\s*$|Ações(?: propostas)?\s*$|Conclusão(?: da investigação)?\s*$|Resumo quantitativo(?: das ações)?\s*$)/i.test(line)) { closeList(); out.push(`<h4>${inline(line)}</h4>`); continue; }
      const item = line.match(/^(?:[-*•]|\d+[.)])\s+(.+)$/);
      if (item) { if (!list) { out.push("<ul>"); list = true; } out.push(`<li>${inline(item[1])}</li>`); continue; }
      closeList();
      if (/^[-*_]{3,}$/.test(line)) continue;
      out.push(`<p>${inline(line)}</p>`);
    }
    closeList();
    return out.join("");
  }
  function editorToMarkdown(editor) {
    function convert(node) {
      if (node.nodeType === Node.TEXT_NODE) return node.nodeValue || "";
      if (node.nodeType !== Node.ELEMENT_NODE) return "";
      const tag = node.tagName.toLowerCase();
      const children = () => Array.from(node.childNodes, convert).join("");
      if (tag === "br") return "\n";
      if (tag === "strong" || tag === "b") return `**${children()}**`;
      if (/^h[1-6]$/.test(tag)) return `\n\n## ${children().trim()}\n\n`;
      if (tag === "li") return `- ${children().trim()}\n`;
      if (tag === "ul" || tag === "ol") return `\n${children()}\n`;
      if (tag === "table") {
        const rows = Array.from(node.querySelectorAll("tr")).map((row) => Array.from(row.children).filter((cell) => /^(TH|TD)$/.test(cell.tagName)).map((cell) => convert(cell).trim().replace(/\|/g, "\\|").replace(/\n/g, " ")));
        if (!rows.length) return "";
        const line = (cells) => `| ${cells.join(" | ")} |`;
        return `\n\n${line(rows[0])}\n${line(rows[0].map(() => "---"))}\n${rows.slice(1).map(line).join("\n")}\n\n`;
      }
      if (tag === "p" || tag === "div") return `\n\n${children()}\n\n`;
      return children();
    }
    return Array.from(editor.childNodes, convert).join("").replace(/\n{3,}/g, "\n\n").trim();
  }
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
              ? "✓ Aprovado"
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
              <strong class="${c.decision_status === "aprovado" ? "qcase-approved" : ""}">${stText}</strong>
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
  function fitGraphNodes() {
    const svg = $("#graph-canvas .viz-svg");
    if (!svg || !state.view) return;
    const nodes = [...svg.querySelectorAll(".g-node")];
    if (!nodes.length) return;
    const bounds = nodes.map((node) => {
      const box = node.getBBox();
      const matrix = node.transform.baseVal.consolidate()?.matrix;
      if (!matrix) return null;
      const corners = [
        new DOMPoint(box.x, box.y), new DOMPoint(box.x + box.width, box.y),
        new DOMPoint(box.x, box.y + box.height), new DOMPoint(box.x + box.width, box.y + box.height),
      ].map((point) => point.matrixTransform(matrix));
      return { left: Math.min(...corners.map((point) => point.x)), right: Math.max(...corners.map((point) => point.x)), top: Math.min(...corners.map((point) => point.y)), bottom: Math.max(...corners.map((point) => point.y)) };
    }).filter(Boolean);
    if (!bounds.length) return;
    const padding = 28;
    const left = Math.min(...bounds.map((box) => box.left)) - 55;
    const right = Math.max(...bounds.map((box) => box.right)) + padding;
    const top = Math.min(...bounds.map((box) => box.top)) - padding;
    const bottom = Math.max(...bounds.map((box) => box.bottom)) + padding;
    state.view.box = [left, top, right - left, bottom - top];
    svg.setAttribute("viewBox", state.view.box.join(" "));
  }
  async function openAccount(id, { fitGraph = false } = {}) {
    if (!/^ACC-\d{3,6}$/.test(id)) return;
    if (id !== state.current) contextTab = "financeiro";
    const request = ++state.request;
    ++inspectRequest;
    inspected = null;
    $("#graph-canvas").classList.add("graph-empty");
    $("#graph-canvas").textContent = "Carregando grafo…";
    try {
      const ws = await api(`/api/accounts/${encodeURIComponent(id)}/workspace`);
      if (request !== state.request) return;
      state.ws = ws; state.current = id; state.selected = null; state.graphFilter = null;
      document.dispatchEvent(new Event("safeone:account-change"));
      if (fitGraph) state.view = null;
      state.workspaces[id] = ws; state.recentVisited = [id, ...state.recentVisited.filter((x) => x !== id)];
      history.replaceState(null, "", `#${encodeURIComponent(id)}`);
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
  let ledgerSubtab = "transactions";
  let ledgerWatsonFilter = null;
  let ledgerWatsonMessage = "";
  let ledgerWatsonStatus = "";
  let ledgerWatsonBusy = false;
  let ledgerWatsonRequest = 0;
  const riskHypotheses = new Map();
  const decisionAnalyses = new Map();
  const selectionRevisions = new Map();
  const decisionReportsPending = new Set();
  const decisionGeneratedReports = new Map();
  const weightPollTimers = new Map();
  let decisionSubtab = "actions";
  let activeSignal = null;
  const inspector = $("#context-inspector");
  const number = (v) => v == null ? "A confirmar" : NUM.format(v);
  const money = (v) => v == null ? "A confirmar" : BRL.format(v);
  const minutes = (v) => v == null ? "A confirmar" : `${number(v)} min`;
  const row = (name, value) => `<tr><th scope="row">${esc(name)}</th><td>${esc(value)}</td></tr>`;
  const table = (rows) => `<table class="context-table"><tbody>${rows.join("")}</tbody></table>`;
  const section = (title, content, calculated = false) => `<div class="ep-box ${calculated ? "ep-calc context-calculated" : "ep-fact context-facts"}"><div class="ep-head"><span class="epistemic-badge ${calculated ? "epistemic-calc" : "epistemic-fact"}">${calculated ? "ƒ" : "■"} ${esc(title)}</span></div><div class="context-section-content">${content}</div></div>`;
  async function generateDecisionSuggestion(accountId) {
    if (decisionAnalyses.get(accountId)?.busy) return;
    const originalSelection = [...(state.selectedActionsByAcc[accountId] || [])].sort().join("\n");
    const originalRevision = selectionRevisions.get(accountId) || 0;
    const originalContext = state.workspaces[accountId]?.decision_context_hash;
    if (inspected?.account_id === accountId && contextTab === "decisao") saveDecisionDraft();
    decisionAnalyses.set(accountId, { busy: true });
    if (inspected?.account_id === accountId && contextTab === "decisao" && contextMode !== "statement") renderDecisionSection();
    try {
      const response = await fetch(`/api/accounts/${encodeURIComponent(accountId)}/decision/suggest`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ decision_context_hash: originalContext || null }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || `Erro ${response.status}`);
      const currentSelection = [...(state.selectedActionsByAcc[accountId] || [])].sort().join("\n");
      const available = new Set((state.workspaces[accountId]?.decision_desk.proposed_actions || []).map((action) => action.action_id));
      if (state.workspaces[accountId]?.decision_desk.decision) {
        decisionAnalyses.set(accountId, { text: "O caso já foi decidido; a sugestão não foi aplicada." });
      } else if (currentSelection !== originalSelection || (selectionRevisions.get(accountId) || 0) !== originalRevision) {
        decisionAnalyses.set(accountId, { text: "A seleção foi alterada durante a análise. Sua seleção foi preservada; peça outra sugestão se desejar." });
      } else if (!originalContext || data.decision_context_hash !== originalContext || state.workspaces[accountId]?.decision_context_hash !== originalContext) {
        throw new Error("Os dados do caso mudaram durante a análise. Sua seleção foi preservada; reabra a conta e tente novamente.");
      } else if (!Array.isArray(data.selected_action_ids) || data.selected_action_ids.some((id) => !available.has(id))) {
        throw new Error("A resposta contém ações que não estão mais disponíveis. Sua seleção foi preservada.");
      } else {
        state.selectedActionsByAcc[accountId] = new Set(data.selected_action_ids);
        const explanation = String(data.explanation || "")
          .replace(/\bevidence_by_action\b/gi, "as evidências de cada ação")
          .replace(/\btransactions_in_trace\b/gi, "o rastro das transações")
          .replace(/\bdisputes_in_trace\b/gi, "as contestações identificadas")
          .replace(/\bcascade_layers\b/gi, "o caminho dos recursos");
        decisionAnalyses.set(accountId, { text: cleanDecisionText(explanation) || (data.selected_action_ids.length ? "" : "Nenhuma ação selecionada pelo SafeOne AI.") });
      }
    } catch (error) {
      decisionAnalyses.set(accountId, { text: `Não foi possível consultar o SafeOne AI: ${error.message}` });
    }
    if (contextTab === "decisao" && contextMode !== "statement" && inspected?.account_id === accountId) { saveDecisionDraft(); renderDecisionSection(); }
  }
  async function generateRiskHypothesis(accountId) {
    if (riskHypotheses.get(accountId)?.busy) return;
    riskHypotheses.set(accountId, { busy: true });
    if (contextTab === "risco" && contextMode !== "statement" && inspected?.account_id === accountId) renderContext();
    try {
      const message = `Para a conta ${accountId}, analise uma hipótese alternativa legítima para o padrão observado. Responda de forma concisa em texto simples, sem HTML ou Markdown, com exatamente três parágrafos identificados assim: "Hipótese Alternativa:" (uma explicação plausível), "Coisas que enfraquecem a hipótese:" (evidências contrárias ou dados ausentes) e "Outros Fatores de Risco:" (riscos presentes nos dados além dos já considerados na pontuação; se não houver dados suficientes, diga isso). Não invente fatos e não registre nenhuma decisão.`;
      const response = await fetch("/api/watson/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message, selected_account: accountId }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || `Erro ${response.status}`);
      const text = String(data.text || "O SafeOne AI não devolveu uma hipótese.")
        .replace(/<[^>]*>/g, " ")
        .replace(/\*\*|__|`|^\s*#{1,6}\s*/gm, "")
        .replace(/[^\S\r\n]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
      riskHypotheses.set(accountId, { text });
    } catch (error) {
      riskHypotheses.set(accountId, { text: `Não foi possível gerar a hipótese: ${error.message}` });
    }
    if (contextTab === "risco" && contextMode !== "statement" && inspected?.account_id === accountId) renderContext();
  }
  async function inspectAccount(id) {
    if (id !== state.selected) { ledgerWatsonFilter = null; ledgerWatsonMessage = ""; ledgerWatsonStatus = ""; ledgerWatsonBusy = false; ledgerWatsonRequest++; if (ledgerFilter === "watson") ledgerFilter = "all"; }
    const request = ++inspectRequest;
    lastInspected = { graph: state.current, account: id };
    actionHoverFilter = null;
    inspected = null;
    timelineSelected = null;
    state.selected = id; state.graphFilter = null; activeSignal = null; contextMode = null;
    document.dispatchEvent(new Event("safeone:account-change"));
    const layout = $(".graph-layout");
    const openingInspector = inspector.hidden || layout.classList.contains("context-rail-closed");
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
    if (openingInspector && ["financeiro", "risco", "med"].includes(contextTab)) fitGraphNodes();
    try {
      const ws = await api(`/api/accounts/${encodeURIComponent(id)}/workspace`);
      if (request !== inspectRequest) return;
      state.workspaces[id] = ws; inspected = ws;
      if (!state.selectedActionsByAcc[id]) state.selectedActionsByAcc[id] = new Set();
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
    $("#context-identity").innerHTML = `<div class="context-name"><h2>${esc(a.holder)}</h2><span class="score-pill ${scoreTone(c.score)}">Score ${number(c.score)}/100</span></div><div class="context-meta"><span class="insp-acc-id">${esc(a.account_id)}</span> · ${esc(a.holder_type)} · ${esc(a.institution_name)}</div><div class="context-indicators"><span class="mini-tag">${number(a.age_days)} dias</span>${led.direct_disputes_count ? `<span class="mini-tag tag-disp">⚑ ${number(led.direct_disputes_count)} MED</span>` : ""}<span class="mini-tag">Repasse ${number(c.pass_through.percent)}%</span>${d.min_lag_minutes !== null ? `<span class="mini-tag">Dwell ${number(d.min_lag_minutes)}m</span>` : ""}<span class="context-hypothesis"><strong>Hipótese:</strong> ${esc(c.typology.label)}</span></div>`;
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
      const hypothesis = riskHypotheses.get(a.account_id);
      const hypothesisText = hypothesis?.text ? esc(hypothesis.text).replace(/(Hipótese Alternativa:|Coisas que enfraquecem a hipótese:|Outros Fatores de Risco:)/gi, "<strong>$1</strong>") : "";
      const hypothesisControls = `<div class="risk-ai-controls"><span class="ledger-watson-icon" aria-hidden="true">✦</span><span>Explore outra explicação para os sinais da conta.</span><button type="button" class="btn btn-primary" data-generate-hypothesis ${hypothesis?.busy ? "disabled" : ""}>${hypothesis?.busy ? `Gerando ${aiLoadingDots}` : "Gerar hipótese com SafeOne AI"}</button></div><div class="risk-ai-result" role="status" aria-live="polite">${hypothesis?.busy ? `SafeOne AI está analisando a conta ${aiLoadingDots}` : hypothesisText}</div>`;
      const signalRows = c.signals.map((sig) => `<tr class="context-risk-row ${activeSignal === sig.name ? "active" : ""}" data-context-signal="${esc(sig.name)}"><th scope="row"><button type="button" class="context-signal-link">${esc(sig.label)}</button><div class="context-note">${esc(sig.evidence)}</div></th><td>${number(sig.points_contribution)} / ${number(sig.max_points)} pts</td></tr>`).join("");
      html = section(`Decomposição do score · ${number(c.score)}/100`, `<p class="context-note context-section-text">Selecione um sinal para destacar as evidências disponíveis no grafo.</p><table class="context-table"><tbody>${signalRows}</tbody></table>`) + section("Hipóteses alternativas legítimas", (alternatives.length ? alternatives.map((q) => `<p class="context-section-text">${esc(q.pre_answer)}</p>`).join("") : '<p class="context-note context-section-text">Nenhuma hipótese alternativa identificada nos dados disponíveis. Requer análise.</p>') + hypothesisControls);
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
    get: () => "Pedro Ammes",
    set: () => {},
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
        <div class="decision-body" data-decision-panel="actions" ${decisionSubtab !== "actions" ? "hidden" : ""}>
          <div class="decision-justification">
            <strong>Fundamentação:</strong> ${esc(shortSummaries[summary] || summary)}
            Saldo líquido (24h): <strong>${BRL.format(ws.concrete_facts.ledger_summary_24h.inbound_total - ws.concrete_facts.ledger_summary_24h.outbound_total)}</strong>.
          </div>
          <div class="table-scroll decision-actions-table">
            <table class="forensic-table">
              <colgroup><col style="width:7%"><col style="width:13%"><col style="width:28%"><col style="width:31%"><col style="width:21%"></colgroup>
              <thead>
                <tr>
                  <th>Exec.</th>
                  <th>ID</th>
                  <th>Ação Proposta</th>
                  <th>Justificativa Específica</th>
                  <th class="num">Impacto Financeiro</th>
                </tr>
              </thead>
              <tbody>
                ${desk.proposed_actions
                  .map((a) => {
                    const checked = selSet.has(a.action_id);
                    const impact =
                      a.type === "bloquear_conta"
                        ? `Preserva ~${BRL.format(a.estimated_preserved || 0)}`
                        : `Devolução ${BRL.format(a.amount || 0)}`;
                    return `
                    <tr class="decision-action-row" data-action-row data-action-id="${esc(a.action_id)}">
                      <td><input type="checkbox" data-toggle-action="${esc(a.action_id)}" ${checked ? "checked" : ""} aria-label="Selecionar ${esc(a.action_id)}"></td>
                      <td class="mono"><strong>${esc(a.action_id)}</strong></td>
                      <td><strong>${esc(a.label)}</strong></td>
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

        </div>
        <div class="decision-body" data-decision-panel="report" ${decisionSubtab !== "report" ? "hidden" : ""}>
          <div class="decision-report-count">Ações selecionadas: <strong>${selSet.size}/${desk.proposed_actions.length}</strong></div>
          <div class="decision-form-grid">
            <div class="field-group">
              <span>Analista responsável: <strong>${esc(analystStore.get())}</strong></span>
            </div>
            <div class="field-group">
              <div class="decision-report-label">
                <span>Relatório da decisão</span>
                <button type="button" class="btn-link-corr" id="btn-safeone-report" ${decisionReportsPending.has(ws.account_id) ? "disabled" : ""}>✦ ${decisionReportsPending.has(ws.account_id) ? `Gerando relatório ${aiLoadingDots}` : "Gerar relatório com SafeOne AI"}</button>
              </div>
              <div id="analyst-note-input" class="decision-report-preview decision-report-input" contenteditable="true" role="textbox" aria-label="Relatório da decisão" aria-multiline="true" data-placeholder="Digite o texto da decisão…">${renderReportMarkdown(savedDraft)}</div>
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
      const weightUpdate = desk.weight_update;
      const weightComplaints = desk.weight_complaints || [];
      if (weightUpdate?.status === "pending" && !weightPollTimers.has(ws.account_id)) {
        const id = ws.account_id;
        weightPollTimers.set(id, setTimeout(async () => {
          weightPollTimers.delete(id);
          if (inspected?.account_id !== id || contextTab !== "decisao") return;
          try {
            await refreshDecisionAccount(id);
            if (state.current) {
              state.ws = await api(`/api/accounts/${encodeURIComponent(state.current)}/workspace`);
              state.workspaces[state.current] = state.ws;
              const score = state.ws.calculated_metrics.score;
              $("#graph-score").innerHTML = `<span class="score-pill ${scoreTone(score)}">Score ${number(score)}</span>`;
              renderGraph();
            }
          } catch (err) { decisionMessage(err.message, true); }
        }, 3000));
      }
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
              ${savedDecision.generated_report ? `<div class="decision-report-preview" style="margin-top:10px">${renderReportMarkdown(savedDecision.generated_report)}</div>` : ""}
            </div>
            <div style="display:flex;gap:7px;flex-wrap:wrap">
              ${ok && !notices ? `<button type="button" class="btn btn-primary" id="btn-trigger-notices">✉ Redigir Avisos (Titular e Vítimas)</button>` : ""}
              ${weightUpdate?.status === "applied" ? `<button type="button" class="btn btn-secondary" data-weight-complaint-toggle>Contestar alteração de pesos</button>` : ""}
            </div>
          </div>

          ${weightUpdate?.status === "pending" ? `<div class="risk-ai-result">SafeOne AI está avaliando os pesos automaticamente…</div>` : ""}
          ${weightUpdate?.status === "failed" ? `<div class="risk-ai-result">Não foi possível atualizar os pesos automaticamente. Os pesos anteriores foram mantidos. <button type="button" class="btn btn-secondary" data-weight-retry>Tentar novamente</button></div>` : ""}
          ${weightUpdate?.status === "applied" ? `<div class="risk-ai-result"><strong>Pesos atualizados automaticamente</strong><p>${weightUpdate.case_count + (weightUpdate.reference_count || 0)} casos considerados.</p><p>${esc(weightUpdate.explanation)}</p>${Object.entries(weightUpdate.weights).map(([key, value]) => `<div>${esc(state.overview?.weights?.find((w) => w.signal === key)?.label || key)}: ${NUM.format(weightUpdate.before[key])} → <strong>${NUM.format(value)}</strong></div>`).join("")}<form data-weight-complaint-form hidden><label>Explique sua queixa<textarea class="input-text" name="message" maxlength="2000" required rows="3"></textarea></label><button class="btn btn-primary" type="submit">Registrar queixa</button></form>${weightComplaints.length ? `<p>${weightComplaints.length} ${weightComplaints.length === 1 ? "queixa registrada" : "queixas registradas"} para revisão.</p>` : ""}</div>` : ""}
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

          ${feedback && !weightUpdate ? `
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

    const analysis = decisionAnalyses.get(ws.account_id);
    const analysisHtml = !savedDecision && desk.proposed_actions.length ? `<div class="decision-ai" data-decision-panel="actions" ${decisionSubtab !== "actions" ? "hidden" : ""}><div class="risk-ai-controls"><span class="ledger-watson-icon" aria-hidden="true">✦</span><span>Selecione as ações para o caso.</span><button type="button" class="btn btn-primary" data-decision-ai ${analysis?.busy ? "disabled" : ""}>${analysis?.busy ? `Analisando ${aiLoadingDots}` : "Sugerir ações com SafeOne AI"}</button></div><div class="risk-ai-result" role="status" aria-live="polite">${analysis?.busy ? `SafeOne AI está analisando o caso ${aiLoadingDots}` : esc(analysis?.text || "")}</div></div>` : "";
    sec.innerHTML = `
      ${!savedDecision && desk.proposed_actions.length ? `<div class="decision-subtabs" role="tablist" aria-label="Etapas da decisão"><button type="button" role="tab" data-decision-subtab="actions" aria-selected="${decisionSubtab === "actions"}">Escolher ações</button><button type="button" role="tab" data-decision-subtab="report" aria-selected="${decisionSubtab === "report"}">Relatório</button></div>` : ""}
      ${analysisHtml}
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
      const normalizeSearch = (value) => String(value).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("pt-BR").replace(/\s+/g, " ").trim();
      const approximateName = (actual, query) => {
        const source = normalizeSearch(actual), target = normalizeSearch(query);
        if (source.includes(target)) return true;
        const words = source.match(/[a-z0-9]+/g) || [], wanted = target.match(/[a-z0-9]+/g) || [];
        const near = (a, b) => {
          if (a === b) return true;
          if (b.length < 5 || Math.abs(a.length - b.length) > 1) return false;
          let i = 0, j = 0, differences = 0;
          while (i < a.length && j < b.length) {
            if (a[i] === b[j]) { i++; j++; continue; }
            if (++differences > 1) return false;
            if (a.length >= b.length) i++;
            if (b.length >= a.length) j++;
          }
          return differences + (i < a.length || j < b.length ? 1 : 0) <= 1;
        };
        return wanted.length > 0 && wanted.every((word) => words.some((candidate) => near(candidate, word)));
      };
      const nodesByAccount = new Map((ws.topology?.nodes || []).map((node) => [node.account_id, node]));
      const focusFields = {
        focus_account_id: facts.account.account_id,
        focus_holder_type: facts.account.holder_type,
        focus_institution: facts.account.institution_name,
        focus_age_days: facts.account.age_days,
        focus_med_count: facts.ledger_summary_24h.direct_disputes_count,
        focus_pass_through_percent: ws.calculated_metrics.pass_through.percent,
        focus_dwell_minutes: ws.calculated_metrics.dwell_time.min_lag_minutes,
      };
      const matchesWatson = (tx) => {
        if (!ledgerWatsonFilter) return false;
        const f = ledgerWatsonFilter, accountId = facts.account.account_id;
        const time = new Date(tx.at);
        const timeMinutes = time.getHours() * 60 + time.getMinutes();
        const clockMinutes = (value) => { const [hours, minutes] = value.split(":").map(Number); return hours * 60 + minutes; };
        const start = f.local_time_from == null ? null : clockMinutes(f.local_time_from);
        const end = f.local_time_to == null ? null : clockMinutes(f.local_time_to);
        const matchesTime = start == null && end == null || Number.isFinite(timeMinutes) && (start != null && end != null && start > end ? timeMinutes >= start || timeMinutes <= end : (start == null || timeMinutes >= start) && (end == null || timeMinutes <= end));
        const young = (age) => typeof age === "number" && age < f.account_age_under_days;
        const matchesAge = f.account_age_under_days == null || (f.account_age_side === "source" ? young(tx.src_age_days) : f.account_age_side === "destination" ? young(tx.dst_age_days) : young(tx.src_age_days) || young(tx.dst_age_days));
        const matchesCondition = ({ field, operator, value }) => {
          let actual = field === "src_holder_type" ? nodesByAccount.get(tx.src_account_id)?.holder_type : field === "dst_holder_type" ? nodesByAccount.get(tx.dst_account_id)?.holder_type : field.startsWith("focus_") ? focusFields[field] : tx[field];
          if (actual == null) return false;
          if (field === "at") { actual = Date.parse(actual); value = Date.parse(value); if (!Number.isFinite(actual) || !Number.isFinite(value)) return false; }
          if (operator === "eq") return typeof actual === "string" && typeof value === "string" ? normalizeSearch(actual) === normalizeSearch(value) : actual === value;
          if (operator === "contains") return typeof actual === "string" && (["src_institution", "dst_institution", "src_holder", "dst_holder", "focus_institution"].includes(field) ? approximateName(actual, value) : normalizeSearch(actual).includes(normalizeSearch(value)));
          if (typeof actual !== "number" || typeof value !== "number") return false;
          return operator === "gt" ? actual > value : operator === "gte" ? actual >= value : operator === "lt" ? actual < value : operator === "lte" ? actual <= value : false;
        };
        const matchesConditions = (f.conditions || []).every(matchesCondition) && (!f.any_conditions || f.any_conditions.some(matchesCondition));
        const matchesInstitution = f.same_institution == null || (tx.src_institution && tx.dst_institution && (tx.src_institution.toLocaleLowerCase("pt-BR") === tx.dst_institution.toLocaleLowerCase("pt-BR")) === f.same_institution);
        return (!f.direction || (f.direction === "in" ? tx.dst_account_id === accountId : tx.src_account_id === accountId)) &&
          matchesAge && matchesConditions && matchesTime && matchesInstitution &&
          (f.min_amount == null || tx.amount >= f.min_amount) && (f.max_amount == null || tx.amount <= f.max_amount) &&
          (f.above_amount == null || tx.amount > f.above_amount) && (f.below_amount == null || tx.amount < f.below_amount) &&
          (f.disputed == null || !!tx.disputed === f.disputed) &&
          (!f.account || tx.src_account_id === f.account || tx.dst_account_id === f.account) &&
          (!f.channel || String(tx.channel || "").toLocaleLowerCase("pt-BR") === f.channel.toLocaleLowerCase("pt-BR")) &&
          (!f.hop || (f.hop === "in" ? tx.hop_level < 0 : f.hop === "hop1" ? tx.hop_level === 1 : tx.hop_level >= 2));
      };
      let watsonRecords = allTxs.filter(matchesWatson);
      if (ledgerWatsonFilter?.sort_by) {
        const field = ledgerWatsonFilter.sort_by;
        const sign = ledgerWatsonFilter.sort_order === "asc" ? 1 : -1;
        watsonRecords.sort((a, b) => sign * (field === "at" ? Date.parse(a.at) - Date.parse(b.at) : a.amount - b.amount));
      }
      if (ledgerWatsonFilter?.limit) watsonRecords = watsonRecords.slice(0, ledgerWatsonFilter.limit);
      const filters = [["all", `Todas (${allTxs.length})`], ["in", `Entradas (${allTxs.filter((t) => t.hop_level < 0).length})`], ["hop1", `1º Salto (${allTxs.filter((t) => t.hop_level === 1).length})`], ["hop2", `Cascata 2º+ Salto (${allTxs.filter((t) => t.hop_level >= 2).length})`], ["disputes", `⚑ Relatos MED (${disputes.length})`]];
      const filterButton = ([key, label]) => `<button type="button" class="fpill ${ledgerFilter === key ? "active" : ""}" data-context-ledger-filter="${key}" ${key === "watson" && !ledgerWatsonFilter ? "disabled title=\"Envie um pedido ao SafeOne AI primeiro\"" : ""}>${label}</button>`;
      const timelineOpen = $("#graph-timeline").classList.contains("is-open");
      const controls = `<div class="context-ledger-toolbar"><div class="filter-pills context-ledger-filters">${filters.map(filterButton).join("")}</div><button type="button" class="btn btn-secondary context-timeline-toggle" id="timeline-toggle" aria-expanded="${timelineOpen}" aria-controls="graph-timeline">${timelineOpen ? "Fechar linha do tempo" : "Ver linha do tempo"}</button></div>`;
      const activeFilter = ledgerSubtab === "watson" ? "watson" : ledgerFilter;
      const records = activeFilter === "disputes" ? disputes : activeFilter === "watson" ? watsonRecords : allTxs.filter((t) => activeFilter === "all" || (activeFilter === "in" && t.hop_level < 0) || (activeFilter === "hop1" && t.hop_level === 1) || (activeFilter === "hop2" && t.hop_level >= 2));
      const columns = activeFilter === "disputes" ? '<th>Transação</th><th>Vítima / Banco Origem</th><th>Conta Recebedora</th><th>Relato da Vítima</th><th>Reação após Pix</th><th class="num">Valor Contestado</th>' : '<th>TX ID</th><th>Horário</th><th>Camada</th><th>Origem</th><th>Destino</th><th>Canal</th><th class="num">Valor</th><th>Situação</th>';
      const columnWidths = activeFilter === "disputes" ? [12, 18, 15, 22, 15, 18] : [12, 10, 13, 16, 16, 7, 14, 12];
      const colgroup = `<colgroup>${columnWidths.map((width) => `<col style="width:${width}%">`).join("")}</colgroup>`;
      const rows = records.map((item) => {
        if (activeFilter === "disputes") return `<tr class="row-disputed ${timelineSelected === item.transaction_id ? "row-highlighted" : ""}" data-context-tx="${esc(item.transaction_id)}"><td class="mono">${esc(item.transaction_id)}</td><td><strong>${esc(item.src_account_id)}</strong> · ${esc(item.src_holder)}<div class="small muted">${esc(item.src_institution)}</div></td><td class="mono">${esc(item.dst_account_id)} ${item.is_direct ? "" : '<span class="mini-tag tag-disp">A Montante</span>'}</td><td>${esc(item.reason)}</td><td class="mono">${item.victim_reaction_minutes == null ? "—" : `+${number(item.victim_reaction_minutes)} min`}</td><td class="num"><strong>${esc(money(item.amount))}</strong></td></tr>`;
        const hopClass = item.hop_level < 0 ? "hop-in" : item.hop_level === 1 ? "hop-out1" : "hop-out2";
        return `<tr class="${item.disputed ? "row-disputed" : ""} ${timelineSelected === item.tx_id ? "row-highlighted" : ""}" data-context-tx="${esc(item.tx_id)}"><td class="mono">${esc(item.tx_id)}</td><td class="mono">${esc(new Date(item.at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }))} <span class="muted">(-${number(item.minutes_ago)}m)</span></td><td><span class="hop-badge ${hopClass}">${esc(item.direction_label).replace(/ \(([^)]*Salto[^)]*)\)/, "<br>($1)")}</span></td><td><span class="mono">${esc(item.src_account_id)}</span><div class="small muted">${esc(item.src_institution)} · ${number(item.src_age_days)}d</div></td><td><span class="mono">${esc(item.dst_account_id)}</span><div class="small muted">${esc(item.dst_institution)} · <strong style="color:${item.dst_age_days < 30 ? "var(--red-600)" : "inherit"}">${number(item.dst_age_days)}d</strong></div></td><td class="mono">${esc(item.channel)}</td><td class="num"><strong>${esc(money(item.amount))}</strong></td><td>${item.disputed ? '<span class="mini-tag tag-disp ledger-dispute-badge">⚑ Contestada<br>MED</span>' : '<span class="muted small">Liquidada</span>'}</td></tr>`;
      }).join("");
      const watsonStatus = `${esc(ledgerWatsonStatus)}${ledgerWatsonFilter ? ` · ${watsonRecords.length} resultado(s)` : ""}`;
      const watsonForm = `<form class="ledger-watson-form" id="ledger-watson-form"><div class="ledger-watson-controls"><span class="ledger-watson-icon" aria-hidden="true">✦</span><input id="ledger-watson-input" name="message" aria-label="Descreva as transações que deseja encontrar" maxlength="1000" required value="${esc(ledgerWatsonMessage)}" placeholder="Descreva o que deseja encontrar" ${ledgerWatsonBusy ? "disabled" : ""}><button type="submit" class="btn btn-primary" ${ledgerWatsonBusy ? "disabled" : ""}>${ledgerWatsonBusy ? `Consultando ${aiLoadingDots}` : "Pergunte ao SafeOne AI"}</button></div><p class="ledger-watson-status" role="status">${watsonStatus}</p></form>`;
      const subtabs = `<div class="decision-subtabs" role="tablist" aria-label="Consulta do livro-razão"><button type="button" role="tab" data-ledger-subtab="transactions" aria-selected="${ledgerSubtab === "transactions"}">Transações</button><button type="button" role="tab" data-ledger-subtab="watson" aria-selected="${ledgerSubtab === "watson"}">Pesquisa com SafeOne AI</button></div>`;
      const emptyMessage = ledgerSubtab === "watson" && !ledgerWatsonFilter ? "Descreva as transações que deseja encontrar." : "Nenhum registro para o filtro selecionado.";
      const html = `<div class="ep-box ep-fact"><div class="context-section-content">${subtabs}${ledgerSubtab === "watson" ? watsonForm : controls}${rows ? `<div class="table-scroll context-ledger-table"><table class="forensic-table">${colgroup}<thead><tr>${columns}</tr></thead><tbody>${rows}</tbody></table></div>` : `<p class="context-note context-section-text">${emptyMessage}</p>`}</div></div>`;

    container.innerHTML = html;
  }
  $("#context-body").addEventListener("submit", async (event) => {
    if (event.target.id !== "ledger-watson-form") return;
    event.preventDefault();
    const message = event.target.elements.message.value.trim();
    const accountId = inspected?.concrete_facts.account.account_id;
    if (!message || !accountId || ledgerWatsonBusy) return;
    const request = ++ledgerWatsonRequest;
    ledgerWatsonMessage = message; ledgerWatsonFilter = null; ledgerWatsonBusy = true; ledgerWatsonStatus = "SafeOne AI está interpretando o pedido…";
    renderLedger();
    try {
      const response = await fetch("/api/watson/ledger-filter", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message, account_id: accountId }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || `Erro ${response.status}`);
      if (request !== ledgerWatsonRequest) return;
      ledgerWatsonStatus = data.explanation;
      if (data.criteria) ledgerWatsonFilter = data.criteria;
    } catch (error) {
      if (request !== ledgerWatsonRequest) return;
      ledgerWatsonStatus = error.message;
    } finally {
      if (request === ledgerWatsonRequest) { ledgerWatsonBusy = false; if (contextTab === "razao" && contextMode !== "statement" && inspected) renderLedger(); }
    }
  });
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
    // O campo editável cresce junto com o conteúdo, sem rolagem interna.
  }
  function saveDecisionDraft() {
    if (!inspected) return;
    const note = $("#analyst-note-input");
    if (note) state.draftNotesByAcc[inspected.account_id] = editorToMarkdown(note);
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
    const name = analystStore.get();
    const selected = state.selectedActionsByAcc[inspected.account_id];
    if (approve && !selected?.size) { decisionMessage("Selecione ao menos uma ação.", true); return; }
    const chosen = inspected.decision_desk.proposed_actions.filter((a) => selected?.has(a.action_id));
    const review = $("#decision-review");
    review.innerHTML = `<strong>${approve ? "Confirmar aprovação da simulação" : "Confirmar rejeição do caso"}</strong><p>Analista: ${esc(name)} · Conta: ${esc(inspected.account_id)}</p>${approve ? `<ul>${chosen.map((a) => `<li>${esc(a.action_id)} — ${esc(a.label)}</li>`).join("")}</ul>` : "<p>As ações propostas serão descartadas e o caso será registrado como falso positivo.</p>"}<div class="decision-review-buttons"><button type="button" class="btn btn-secondary" data-decision-cancel>Cancelar</button><button type="button" class="btn ${approve ? "btn-primary" : "btn-danger"}" data-decision-confirm="${approve ? "approve" : "reject"}">Confirmar ${approve ? "aprovação" : "rejeição"}</button></div>`;
    review.hidden = false;
    review.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }
  async function executeDecision(approve, button) {
    if (!inspected) return;
    const id = inspected.account_id;
    const analyst = analystStore.get();
    const note = state.draftNotesByAcc[id] || "";
    const selected = state.selectedActionsByAcc[id] || new Set();
    if (!analyst || (approve && !selected.size)) { decisionMessage("Informe o analista e selecione as ações necessárias.", true); return; }
    button.disabled = true;
    try {
      await api(`/api/accounts/${encodeURIComponent(id)}/decision`, { method: "POST", body: JSON.stringify({ approved: approve, analyst_name: analyst, selected_action_ids: [...selected], technical_note: "", generated_report: note, validated_questions: [] }) });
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
    const shouldFitGraph = contextTab !== b.dataset.contextTab && ["razao", "financeiro", "risco", "med"].includes(b.dataset.contextTab);
    saveDecisionDraft(); contextTab = b.dataset.contextTab; contextMode = null; renderContext();
    if (shouldFitGraph && inspected) fitGraphNodes();
  }));
  $("#context-body").addEventListener("input", (event) => {
    if (event.target.id === "ledger-watson-input") ledgerWatsonMessage = event.target.value;
    if (event.target.id === "analyst-note-input") resizeDecisionNote();
    if (event.target.id === "analyst-note-input") saveDecisionDraft();
  });
  $("#context-body").addEventListener("submit", async (event) => {
    const form = event.target.closest("[data-weight-complaint-form]");
    if (!form || !inspected) return;
    event.preventDefault();
    const id = inspected.account_id, button = form.querySelector('button[type="submit"]');
    const message = form.elements.message.value.trim();
    if (!message) return;
    button.disabled = true;
    try {
      await api(`/api/accounts/${encodeURIComponent(id)}/weights/complaint`, { method: "POST", body: JSON.stringify({ message }) });
      await refreshDecisionAccount(id);
      decisionMessage("Queixa registrada para revisão.");
    } catch (err) { decisionMessage(err.message, true); button.disabled = false; }
  });
  $("#context-body").addEventListener("change", (event) => {
    const checkbox = event.target.closest("[data-toggle-action]");
    if (!checkbox || !inspected) return;
    const selected = state.selectedActionsByAcc[inspected.account_id];
    if (!selected) return;
    if (checkbox.checked) selected.add(checkbox.dataset.toggleAction); else selected.delete(checkbox.dataset.toggleAction);
    selectionRevisions.set(inspected.account_id, (selectionRevisions.get(inspected.account_id) || 0) + 1);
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
  $("#context-body").addEventListener("click", async (event) => {
    const ledgerTab = event.target.closest("[data-ledger-subtab]");
    if (ledgerTab) { ledgerSubtab = ledgerTab.dataset.ledgerSubtab; renderLedger(); return; }
    const subtab = event.target.closest("[data-decision-subtab]");
    if (subtab) {
      decisionSubtab = subtab.dataset.decisionSubtab;
      document.querySelectorAll("#decision-section [data-decision-subtab]").forEach((button) => button.setAttribute("aria-selected", String(button.dataset.decisionSubtab === decisionSubtab)));
      document.querySelectorAll("#decision-section [data-decision-panel]").forEach((panel) => { panel.hidden = panel.dataset.decisionPanel !== decisionSubtab; });
      if (decisionSubtab === "report") resizeDecisionNote();
      return;
    }
    const selectActions = event.target.closest("[data-select-actions]");
    if (selectActions && inspected) {
      saveDecisionDraft();
      const id = inspected.account_id;
      state.selectedActionsByAcc[id] = new Set(selectActions.dataset.selectActions === "all" ? inspected.decision_desk.proposed_actions.map((action) => action.action_id) : []);
      selectionRevisions.set(id, (selectionRevisions.get(id) || 0) + 1);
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
    const reportButton = event.target.closest("#btn-safeone-report");
    if (reportButton && inspected) {
      const accountId = inspected.account_id;
      if (decisionReportsPending.has(accountId)) return;
      saveDecisionDraft();
      const selectedIds = [...(state.selectedActionsByAcc[accountId] || [])].sort();
      decisionReportsPending.add(accountId);
      reportButton.disabled = true;
      reportButton.innerHTML = `✦ Gerando relatório ${aiLoadingDots}`;
      decisionMessage("SafeOne AI está preparando o relatório…");
      try {
        const response = await fetch(`/api/accounts/${encodeURIComponent(accountId)}/decision/report`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ selected_action_ids: selectedIds }) });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.detail || `Erro ${response.status}`);
        if (state.workspaces[accountId]?.decision_desk.decision || JSON.stringify([...(state.selectedActionsByAcc[accountId] || [])].sort()) !== JSON.stringify(selectedIds)) throw new Error("A decisão ou as ações selecionadas mudaram; gere o relatório novamente.");
        const report = cleanDecisionText(String(data.report).replace(/[█▓▒░▉▊▋▌▍▎▏■□]{2,}/g, ""));
        const reportElement = document.createElement("div");
        reportElement.innerHTML = renderReportMarkdown(report);
        const analystLine = document.createElement("p");
        analystLine.textContent = `Analista responsável: ${analystStore.get().trim()}`;
        reportElement.prepend(analystLine);
        const formattedReport = editorToMarkdown(reportElement);
        state.draftNotesByAcc[accountId] = formattedReport;
        decisionGeneratedReports.set(accountId, formattedReport);
        if (inspected?.account_id === accountId && contextTab === "decisao" && $("#analyst-note-input")) {
          $("#analyst-note-input").innerHTML = renderReportMarkdown(state.draftNotesByAcc[accountId]);
          resizeDecisionNote();
          decisionMessage("");
        }
      } catch (error) {
        if (inspected?.account_id === accountId && contextTab === "decisao") decisionMessage(`Não foi possível gerar o relatório: ${error.message}`, true);
      } finally {
        decisionReportsPending.delete(accountId);
        if (inspected?.account_id === accountId && contextTab === "decisao") {
          const button = $("#btn-safeone-report");
          if (button) { button.disabled = false; button.textContent = "✦ Gerar relatório com SafeOne AI"; }
        }
      }
      return;
    }
    const submit = event.target.closest("[data-submit-decision]");
    if (submit) { prepareDecision(submit.dataset.submitDecision === "approve"); return; }
    if (event.target.closest("[data-decision-cancel]")) { $("#decision-review").hidden = true; return; }
    const confirm = event.target.closest("[data-decision-confirm]");
    if (confirm) { executeDecision(confirm.dataset.decisionConfirm === "approve", confirm); return; }
    const notices = event.target.closest("#btn-trigger-notices");
    if (notices) { runDecisionFollowup("notices", notices); return; }
    if (event.target.closest("[data-weight-complaint-toggle]")) { const form = $("[data-weight-complaint-form]"); if (form) { form.hidden = !form.hidden; if (!form.hidden) form.elements.message.focus(); } return; }
    const retry = event.target.closest("[data-weight-retry]");
    if (retry && inspected) { retry.disabled = true; try { await api(`/api/accounts/${encodeURIComponent(inspected.account_id)}/weights/retry`, { method: "POST" }); await refreshDecisionAccount(inspected.account_id); } catch (err) { decisionMessage(err.message, true); retry.disabled = false; } return; }
    const weightButton = event.target.closest("[data-weight-suggestion]");
    if (weightButton && inspected) {
      const id = inspected.account_id, action = weightButton.dataset.weightSuggestion;
      weightButton.disabled = true;
      weightButton.textContent = action === "suggest" ? "✦ Gerando sugestão…" : "Aplicando pesos…";
      try {
        await api(`/api/accounts/${encodeURIComponent(id)}/weights/${action}`, { method: "POST" });
        await refreshDecisionAccount(id);
        if (action === "apply" && state.current) {
          state.ws = await api(`/api/accounts/${encodeURIComponent(state.current)}/workspace`);
          state.workspaces[state.current] = state.ws;
          const score = state.ws.calculated_metrics.score;
          $("#graph-score").innerHTML = `<span class="score-pill ${scoreTone(score)}">Score ${number(score)}</span>`;
          renderGraph();
        }
      } catch (err) { if (inspected?.account_id === id) { decisionMessage(err.message, true); weightButton.disabled = false; weightButton.textContent = action === "suggest" ? "✦ Avaliar mudanças nos pesos" : "✦ Aplicar pesos sugeridos"; } }
      return;
    }
    const feedback = event.target.closest("[data-submit-feedback]");
    if (feedback) { runDecisionFollowup(feedback.dataset.submitFeedback, feedback); return; }
    if (event.target.closest("#btn-copy-notices")) {
      const content = inspected?.decision_desk.notifications?.display_text || "";
      if (!navigator.clipboard) { decisionMessage("Área de transferência indisponível neste navegador.", true); return; }
      navigator.clipboard.writeText(content).then(() => decisionMessage("Avisos copiados.")).catch(() => decisionMessage("Não foi possível copiar os avisos.", true));
      return;
    }
    if (event.target.closest("[data-decision-ai]") && inspected) {
      void generateDecisionSuggestion(inspected.account_id);
      return;
    }
    const filter = event.target.closest("[data-context-ledger-filter]");
    if (filter) { ledgerFilter = filter.dataset.contextLedgerFilter; renderLedger(); return; }
    if (event.target.closest("[data-generate-hypothesis]") && inspected) {
      void generateRiskHypothesis(inspected.concrete_facts.account.account_id);
      return;
    }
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
      if ($("#graph-timeline").classList.contains("is-open")) $("#timeline-toggle")?.click();
      saveDecisionDraft();
      contextTab = "financeiro";
      ++inspectRequest;
      inspected = null;
      state.selected = null;
      state.graphFilter = null;
      actionHoverFilter = null;
      ledgerHoverFilter = null;
      riskHoverFilter = null;
      state.view = null;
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
  canvas.addEventListener("contextmenu", (event) => {
    const node = event.target.closest(".g-node[data-node-dblpivot]");
    if (!node || !canvas.contains(node)) return;
    event.preventDefault();
    window.SafeOneGrafo.open(node.dataset.nodeDblpivot);
  });
  $("#graph-canvas").addEventListener("click", (event) => {
    if (event.target.closest("[data-expand-origins]")) { $("#group-origins").checked = false; renderGraph(); return; }
    const node = event.target.closest("[data-node-select]");
    if (node) {
      inspectAccount(node.dataset.nodeSelect);
    }
  });
  // Ponte para o chat do SafeOne AI (watson.js): abrir, focar e destacar contas no grafo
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

  function applyTheme(theme) {
    const dark = theme === "dark";
    document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
    $("#theme-icon").textContent = dark ? "☀" : "☾";
    $("#theme-label").textContent = dark ? "Claro Pericial" : "Escuro SOC";
    try { localStorage.setItem("safeone.theme", dark ? "dark" : "light"); } catch (_) {}
    if (state.ws) { renderGraph(); renderTimeline(); }
  }
  $("#btn-theme").addEventListener("click", () => applyTheme(document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark"));
  let savedTheme = "light";
  try { savedTheme = localStorage.getItem("safeone.theme") || "light"; } catch (_) {}
  applyTheme(savedTheme);
  api("/api/overview").then((data) => {
    state.overview = data;
    $("#queue-badge").textContent = data.kpis.suspicious_cases_count;
    $("#directory-badge").textContent = data.kpis.total_accounts_network;
    renderQueue();
    $("#graph-canvas").textContent = "Selecione uma conta na lateral para visualizar o grafo.";
  }).catch((err) => { $("#case-queue-list").textContent = err.message; $("#graph-canvas").textContent = "Não foi possível carregar o grafo."; });
})();
