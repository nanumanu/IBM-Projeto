/* Console do analista do SafeOne. Sem frameworks: estado simples e renderização por template. */
(function () {
  "use strict";
  const $ = (s, el = document) => el.querySelector(s);
  const BRL = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
  const NUM = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 });
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const ACC_RE = /^ACC-\d{3,6}$/;
  const REC = {
    bloquear_e_recuperar: { label: "Bloquear e recuperar valores", cls: "tag-red" },
    bloqueio_cautelar_e_revisao: { label: "Bloqueio cautelar e revisão", cls: "tag-orange" },
    monitorar: { label: "Só monitorar", cls: "tag-gray" },
  };
  const SCENARIO = { "ACC-900001": "Rede de contas-laranja", "ACC-900010": "Loja com muitos clientes", "ACC-900020": "República de estudantes" };

  const state = { scan: null, flows: {}, cases: {}, current: null, extra: [] };

  // ------------------------------------------------------------------ utilidades
  async function api(path, opts = {}) {
    const res = await fetch(path, { headers: { "Content-Type": "application/json" }, ...opts });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.detail || `Erro ${res.status}`);
    return body;
  }
  const sev = (s) => (s >= 85 ? "high" : s >= 60 ? "mid" : "low");
  const sevColor = (s) => ({ high: "#da1e28", mid: "#ff832b", low: "#24a148" }[sev(s)]);
  const caseId = (acc) => "CASO-" + acc.slice(4);
  function toast(msg) {
    const t = $("#toast"); t.textContent = msg; t.classList.add("show");
    clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove("show"), 3200);
  }
  function confirmDialog({ title, body, ok, okClass }) {
    const m = $("#confirm-modal");
    $("#confirm-title").textContent = title;
    $("#confirm-body").innerHTML = body;
    const b = $("#confirm-ok"); b.textContent = ok; b.className = "btn " + (okClass || "");
    m.returnValue = "";
    m.showModal();
    return new Promise((r) => m.addEventListener("close", () => r(m.returnValue === "ok"), { once: true }));
  }
  const analystName = {
    get: () => { try { return localStorage.getItem("safeone.analyst") || ""; } catch { return ""; } },
    set: (v) => { try { localStorage.setItem("safeone.analyst", v); } catch { /* sem armazenamento */ } },
  };
  function actionText(a) {
    return a.type === "bloquear_conta" ? `Bloquear a conta <b>${esc(a.target)}</b>`
      : `Pedir a devolução da transferência <b class="mono">${esc(a.target)}</b>`;
  }
  function actionDetail(a) {
    if (a.reason) return esc(a.reason.charAt(0).toUpperCase() + a.reason.slice(1));
    if (a.amount) return "Valor contestado pela vítima";
    return "Conta investigada";
  }

  // ------------------------------------------------------------------ varredura e fila
  async function loadScan() {
    $("#btn-scan").disabled = true;
    try {
      state.scan = await api("/api/scan");
      await Promise.all(state.scan.suspicious_cases.map(async (c) => {
        state.flows[c.account_id] = await api(`/api/accounts/${c.account_id}/flow`);
      }));
      $("#scan-time").textContent = "Atualizada às " + new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
      renderKpis();
      renderQueue();
      const fromHash = decodeURIComponent(location.hash.slice(1));
      const first = ACC_RE.test(fromHash) ? fromHash : state.scan.suspicious_cases[0]?.account_id;
      if (first && first !== state.current) openAccount(first);
      else if (!first) $("#case").innerHTML = `<div class="card card-pad empty-state"><p>Nenhuma conta passou do limiar na última varredura.</p></div>`;
    } catch (e) {
      $("#case").innerHTML = `<div class="card card-pad empty-state"><p>Não foi possível carregar a varredura: ${esc(e.message)}</p></div>`;
    } finally {
      $("#btn-scan").disabled = false;
    }
  }

  function renderKpis() {
    const cs = state.scan.suspicious_cases;
    const risk = cs.reduce((t, c) => t + (state.flows[c.account_id]?.inbound_total || 0), 0);
    const keep = cs.reduce((t, c) => t + (state.flows[c.account_id]?.remaining || 0), 0);
    const pending = cs.filter((c) => !state.cases[c.account_id]?.decision).length;
    $("#kpis").innerHTML = `
      <div class="kpi fade-in"><div class="kpi-label">Contas avaliadas</div><div class="kpi-value">${state.scan.accounts_evaluated}</div><div class="kpi-note">receberam dinheiro nas últimas 2h</div></div>
      <div class="kpi accent-red fade-in"><div class="kpi-label">Casos suspeitos</div><div class="kpi-value">${cs.length}</div><div class="kpi-note">${pending ? `${pending} aguardando sua decisão` : "todos decididos"}</div></div>
      <div class="kpi fade-in"><div class="kpi-label">Dinheiro que passou pelos casos</div><div class="kpi-value">${BRL.format(risk)}</div><div class="kpi-note">nas últimas 24h</div></div>
      <div class="kpi accent-green fade-in"><div class="kpi-label">Ainda pode ser preservado</div><div class="kpi-value">${BRL.format(keep)}</div><div class="kpi-note">parado nas contas dos casos</div></div>`;
  }

  function queueStatus(acc) {
    const d = state.cases[acc]?.decision;
    if (!d) return `<span class="status-dot"></span>Aguardando sua decisão`;
    return d.status === "aprovado" ? `<span class="status-dot done"></span>Aprovado por ${esc(d.decided_by)}`
      : `<span class="status-dot rejected"></span>Rejeitado por ${esc(d.decided_by)}`;
  }

  function renderQueue() {
    const items = state.scan.suspicious_cases.map((c) => ({ acc: c.account_id, score: c.score, isCase: true }))
      .concat(state.extra.filter((e) => !state.scan.suspicious_cases.some((c) => c.account_id === e.acc)));
    $("#case-list").innerHTML = items.map((it) => `
      <li><button type="button" class="case-item sev-${sev(it.score)}" data-account="${esc(it.acc)}" aria-current="${it.acc === state.current}">
        <span class="score-badge">${NUM.format(it.score)}<small>score</small></span>
        <span>
          <span class="case-item-title">${it.isCase ? caseId(it.acc) : esc(it.acc)}</span>
          <span class="case-item-sub">${it.isCase ? esc(it.acc) + " · " : ""}${esc(SCENARIO[it.acc] || (it.isCase ? "Caso suspeito" : "Consulta avulsa"))}</span>
          <span class="case-item-status">${it.isCase ? queueStatus(it.acc) : (it.score >= 60 ? "Acima do limiar" : "Abaixo do limiar · sem caso")}</span>
        </span>
      </button></li>`).join("");
  }

  // ------------------------------------------------------------------ abrir uma conta
  async function openAccount(acc) {
    state.current = acc;
    history.replaceState(null, "", "#" + acc);
    renderQueue();
    const box = $("#case");
    box.innerHTML = `<div class="card card-pad empty-state"><div class="spinner" aria-hidden="true"></div><p>Investigando ${esc(acc)}…</p></div>`;
    try {
      const c = state.cases[acc] || (state.cases[acc] = {});
      const [score, flow] = await Promise.all([
        c.score || api(`/api/accounts/${acc}/score`),
        state.flows[acc] || api(`/api/accounts/${acc}/flow`),
      ]);
      c.score = score; state.flows[acc] = flow;
      if (score.above_threshold && !c.dossier) c.dossier = await api(`/api/accounts/${acc}/dossier`);
      if (!state.scan?.suspicious_cases.some((x) => x.account_id === acc) && !state.extra.some((e) => e.acc === acc)) {
        state.extra.push({ acc, score: score.score, isCase: false });
      }
      if (state.current === acc) { renderCase(); renderQueue(); }
    } catch (e) {
      box.innerHTML = `<div class="card card-pad empty-state"><p>${esc(e.message)}</p></div>`;
    }
  }

  // ------------------------------------------------------------------ peças da tela do caso
  function gauge(score, threshold) {
    const r = 80, cx = 100, cy = 96;
    const pt = (v) => { const a = Math.PI * (1 - v / 100); return [cx + r * Math.cos(a), cy - r * Math.sin(a)]; };
    const [ex, ey] = pt(Math.max(0.5, score));
    const [t1x, t1y] = pt(threshold);
    const [t0x, t0y] = [cx + (r - 14) * Math.cos(Math.PI * (1 - threshold / 100)), cy - (r - 14) * Math.sin(Math.PI * (1 - threshold / 100))];
    return `<svg class="gauge" viewBox="0 0 200 112" aria-hidden="true">
      <path d="M20 96A80 80 0 0 1 180 96" fill="none" stroke="#e8e8e8" stroke-width="14" stroke-linecap="round"/>
      <path d="M20 96A80 80 0 0 1 ${ex.toFixed(1)} ${ey.toFixed(1)}" fill="none" stroke="${sevColor(score)}" stroke-width="14" stroke-linecap="round"/>
      <line x1="${t0x.toFixed(1)}" y1="${t0y.toFixed(1)}" x2="${t1x.toFixed(1)}" y2="${t1y.toFixed(1)}" stroke="#161616" stroke-width="2.5"/>
      <text x="${t0x.toFixed(1)}" y="${(t0y + 14).toFixed(1)}" font-size="10" text-anchor="middle" fill="#525252">limiar ${threshold}</text>
    </svg>`;
  }

  function signalsHtml(signals) {
    return [...signals].sort((a, b) => b.value * b.weight - a.value * a.weight).map((s) => {
      const lvl = s.value >= 0.75 ? "" : s.value >= 0.4 ? "mid" : s.value > 0 ? "low" : "zero";
      return `<div class="signal ${s.value ? "" : "off"}">
        <div class="signal-top"><span class="signal-name">${esc(s.label)}</span><span class="signal-weight">intensidade ${Math.round(s.value * 100)}% · peso ${NUM.format(s.weight)}</span></div>
        <div class="bar ${lvl}" role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(s.value * 100)}" aria-label="${esc(s.label)}"><span style="width:${s.value * 100}%"></span></div>
        <div class="signal-evidence">${esc(s.evidence)}</div>
      </div>`;
    }).join("");
  }

  function stepperHtml(c) {
    const above = c.score.above_threshold;
    const d = c.decision;
    const steps = ["Detecção", "Investigação", "Dossiê", "Decisão do analista", "Avisos", "Aprendizado"];
    let cls;
    if (!above) cls = ["done", "current", "skipped", "skipped", "skipped", "skipped"];
    else if (!d) cls = ["done", "done", "done", "current", "", ""];
    else if (d.status === "aprovado") cls = ["done", "done", "done", "done", c.notices ? "done" : "current", c.feedback ? "done" : c.notices ? "current" : ""];
    else cls = ["done", "done", "done", "done", "skipped", c.feedback ? "done" : "current"];
    return `<ol class="stepper" aria-label="Etapas do caso">${steps.map((s, i) =>
      `<li class="${cls[i]}" ${cls[i] === "current" ? 'aria-current="step"' : ""}>${s}</li>`).join("")}</ol>`;
  }

  function flowHtml(acc) {
    const f = state.flows[acc];
    const C = window.SafeOneSankey.COLORS;
    return `
      <div class="flow-stats">
        <div class="flow-stat in"><div class="label">Entrou (24h)</div><div class="value">${BRL.format(f.inbound_total)}</div><div class="small muted">de ${f.sources.length} ${f.sources.length === 1 ? "instituição" : "instituições"}</div></div>
        <div class="flow-stat out"><div class="label">Saiu para outras contas</div><div class="value">${BRL.format(f.outbound_total)}</div><div class="small muted">${f.inbound_total ? Math.round(100 * f.outbound_total / f.inbound_total) : 0}% do que entrou</div></div>
        <div class="flow-stat keep"><div class="label">Ainda na conta</div><div class="value">${BRL.format(f.remaining)}</div><div class="small muted">pode ser preservado</div></div>
      </div>
      <div class="flow-scroll">${window.SafeOneSankey.render(f, { centerColor: sevColor(state.cases[acc]?.score?.score ?? 100), neutralRest: !state.cases[acc]?.score?.above_threshold })}</div>
      <div class="legend">
        <span style="--c:${C.entrada}">Entradas por instituição de origem</span>
        <span style="--c:${C.repasse}">Repasse para contas recentes</span>
        <span style="--c:${C.neutro}">Pagamento a conta antiga</span>
        <span style="--c:${C.preservar}">Ainda na conta (pode ser preservado)</span>
        <span style="--c:transparent">⚑ transferência contestada pela vítima</span>
      </div>`;
  }

  function actionsTable(actions, effects) {
    const byId = Object.fromEntries((effects || []).map((e) => [e.action_id, e]));
    return `<div class="table-wrap"><table>
      <thead><tr><th>Ação</th><th>O que será feito</th><th>Motivo</th><th class="num">Valor</th><th>Situação</th></tr></thead>
      <tbody>${actions.map((a) => {
        const e = byId[a.action_id];
        const st = !e ? `<span class="state state-pending">● Aguardando aprovação</span>`
          : e.status === "executada" ? `<span class="state state-done">✓ Executada</span>` : `<span class="state state-off">Descartada</span>`;
        return `<tr><td class="action-id">${esc(a.action_id)}</td><td>${actionText(a)}${e && e.effect ? `<div class="small muted">${esc(e.effect)}</div>` : ""}</td>
          <td class="small">${actionDetail(a)}</td><td class="num">${a.amount ? BRL.format(a.amount) : "—"}</td><td>${st}</td></tr>`;
      }).join("")}</tbody></table></div>`;
  }

  function disputesHtml(disputes) {
    if (!disputes?.length) return "";
    const total = disputes.reduce((t, d) => t + d.amount, 0);
    return `<div class="card card-pad fade-in">
      <div class="card-head"><div><h3>Contestações das vítimas</h3><p>${disputes.length} transferências recebidas foram contestadas, total de ${BRL.format(total)}.</p></div></div>
      <div class="table-wrap"><table><thead><tr><th>Transferência</th><th>Relato da vítima</th><th class="num">Valor</th></tr></thead>
      <tbody>${disputes.map((d) => `<tr><td class="mono">${esc(d.transaction_id)}</td><td>${esc(d.reason)}</td><td class="num">${BRL.format(d.amount)}</td></tr>`).join("")}</tbody></table></div>
    </div>`;
  }

  function decisionBar(c) {
    const n = c.dossier.proposed_actions.length;
    return `<div class="decision fade-in" id="decision">
      <div class="lock" aria-hidden="true"><svg viewBox="0 0 20 20"><rect x="4" y="9" width="12" height="8" rx="2"/><path d="M7 9V6.5a3 3 0 0 1 6 0V9"/></svg></div>
      <div class="decision-text"><strong>Nada é executado sem a sua aprovação</strong><span>${n} ${n === 1 ? "ação proposta" : "ações propostas"} para o ${caseId(c.score.account_id)}. Sua decisão fica registrada com o seu nome.</span></div>
      <div class="decision-form">
        <input id="analyst" placeholder="Seu nome" aria-label="Seu nome" maxlength="80" value="${esc(analystName.get())}">
        <button class="btn btn-danger-outline btn-lg" type="button" data-decide="reject">Rejeitar</button>
        <button class="btn btn-lg" type="button" data-decide="approve">Aprovar ${n} ${n === 1 ? "ação" : "ações"}</button>
      </div>
    </div>`;
  }

  function decisionResult(c) {
    const d = c.decision;
    const ok = d.status === "aprovado";
    return `<div class="card card-pad fade-in" id="result">
      <div class="result-banner ${ok ? "ok" : "no"}">
        <div style="font-size:22px" aria-hidden="true">${ok ? "✓" : "✕"}</div>
        <div><h3>${ok ? "Caso aprovado" : "Caso rejeitado"} por ${esc(d.decided_by)}</h3>
          <p>${ok ? `${d.actions.length} ações executadas${d.amount_requested_back ? `; devolução de ${BRL.format(d.amount_requested_back)} solicitada às instituições` : ""}.`
            : "Nenhuma ação foi executada; as propostas foram descartadas."}</p></div>
      </div>
      <div class="next-actions">
        ${ok && !c.notices ? `<button class="btn" type="button" data-next="notices">Redigir avisos ao titular e às vítimas</button>` : ""}
        ${!c.feedback ? `
          <button class="btn btn-secondary" type="button" data-next="fraud">Confirmar que era fraude</button>
          <button class="btn btn-secondary" type="button" data-next="legit">Registrar falso positivo</button>` : ""}
      </div>
      <p class="small muted" style="margin:12px 0 0">${esc(d.note || "")}</p>
    </div>`;
  }

  function noticesHtml(n) {
    return `<div class="card card-pad fade-in" id="notices">
      <div class="card-head"><div><h3>Avisos redigidos</h3><p>Linguagem simples, sem detalhes da investigação. Prontos para envio pelos canais oficiais.</p></div>
        <button class="btn btn-secondary" type="button" data-copy="notices">Copiar todos</button></div>
      <div class="messages">${n.messages.map((m) => `
        <article class="message"><div class="message-to"><span class="tag ${m.audience === "titular" ? "tag-orange" : "tag-blue"}">${m.audience === "titular" ? "Titular" : "Vítima"}</span><span class="mono muted">${esc(m.account_id)}</span></div>
          <p>${esc(m.message)}</p></article>`).join("")}</div>
    </div>`;
  }

  function feedbackHtml(f) {
    const rows = Object.entries(f.weight_changes);
    const max = Math.max(60, ...rows.flatMap(([, v]) => [v.before, v.after]));
    return `<div class="card card-pad fade-in" id="feedback">
      <div class="card-head"><div><h3>Aprendizado: ${f.label === "fraude" ? "fraude confirmada" : "falso positivo registrado"}</h3>
        <p>Os sinais que pesaram neste caso ${f.label === "fraude" ? "sobem" : "caem"} 10%. ${esc(f.note)}</p></div></div>
      <div class="score-change"><span>Score da conta</span><b>${NUM.format(f.score_before)}</b><span aria-hidden="true">→</span><b style="color:var(--blue)">${NUM.format(f.score_after_learning)}</b></div>
      ${rows.length ? `<div class="weights">${rows.map(([k, v]) => `
        <div class="weight-row"><span>${esc(k)}</span>
          <span class="weight-bars"><span class="before" style="width:${100 * v.before / max}%"></span><span class="after" style="width:${100 * v.after / max}%"></span></span>
          <span class="weight-num">${NUM.format(v.before)} → <b>${NUM.format(v.after)}</b></span></div>`).join("")}</div>
        <div class="legend"><span style="--c:#c6c6c6">Peso antes</span><span style="--c:#0f62fe">Peso depois</span></div>`
        : `<p class="muted">Nenhum sinal pesou o bastante neste caso para mudar de peso.</p>`}
    </div>`;
  }

  // ------------------------------------------------------------------ tela do caso
  function renderCase() {
    const acc = state.current;
    const c = state.cases[acc];
    const s = c.score;
    const d = c.dossier;
    const inv = s.signals;
    const rec = d ? REC[d.recommendation] : null;
    const above = s.above_threshold;
    const flow = state.flows[acc];
    let html = `
      <div class="card card-pad fade-in">
        <div class="case-header">
          <div>
            <div class="case-title"><h1>${above ? caseId(acc) : esc(acc)}</h1>
              ${rec ? `<span class="tag ${rec.cls}">${rec.label}</span>` : `<span class="tag tag-green">Sem caso aberto</span>`}</div>
            <div class="case-meta">
              <span>Conta <b class="mono">${esc(acc)}</b></span>
              <span>Instituição <b>${esc(flow.institution)}</b></span>
              ${SCENARIO[acc] ? `<span>Cenário <b>${esc(SCENARIO[acc])}</b></span>` : ""}
            </div>
          </div>
        </div>
        ${stepperHtml(c)}
      </div>

      <div class="card card-pad fade-in">
        <div class="card-head"><div><h3><span class="section-num">1</span>Por que ${above ? "este caso foi aberto" : "não abrimos caso"}</h3>
          <p>O score soma cinco sinais, cada um com o seu peso. Acima de ${s.threshold} um caso é aberto.</p></div></div>
        <div class="grid-2">
          <div class="gauge-wrap">
            <div>${gauge(s.score, s.threshold)}
              <div class="gauge-value" style="color:${sevColor(s.score)}">${NUM.format(s.score)}</div>
              <div class="gauge-caption">de 100</div></div>
            <div class="verdict ${above ? "verdict-red" : "verdict-green"}">${above
              ? (d ? esc(d.justification) : "Acima do limiar: a conta deve ser investigada antes de qualquer ação.")
              : "Abaixo do limiar: nenhum caso aberto e nenhuma ação recomendada."}</div>
          </div>
          <div class="signals">${signalsHtml(inv)}</div>
        </div>
      </div>

      <div class="card card-pad fade-in">
        <div class="card-head"><div><h3><span class="section-num">2</span>Para onde foi o dinheiro</h3>
          <p>Últimas 24 horas. Passe o mouse sobre as faixas para ver cada valor.</p></div></div>
        ${flowHtml(acc)}
      </div>
      ${d ? disputesHtml(d.disputes) : ""}`;

    if (d) {
      html += `
      <div class="card card-pad fade-in">
        <div class="card-head"><div><h3><span class="section-num">3</span>Ações propostas</h3>
          <p>${!d.proposed_actions.length ? "Nenhuma ação proposta para este caso." : !c.decision ? "Revise antes de decidir. Nada abaixo foi executado ainda."
            : c.decision.status === "aprovado" ? "Situação de cada ação depois da sua aprovação." : "As ações foram descartadas com a rejeição."}</p></div></div>
        ${d.proposed_actions.length ? actionsTable(d.proposed_actions, c.decision?.actions) : ""}
        <details style="margin-top:14px"><summary class="small" style="cursor:pointer;color:var(--text-2)">Checklist antes de decidir</summary>
          <ul class="small" style="color:var(--text-2)">${d.checklist.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></details>
      </div>`;
      html += c.decision ? decisionResult(c) : decisionBar(c);
      if (c.notices) html += noticesHtml(c.notices);
      if (c.feedback) html += feedbackHtml(c.feedback);
    }
    $("#case").innerHTML = html;
  }

  // ------------------------------------------------------------------ ações do analista
  async function decide(approve) {
    const acc = state.current;
    const c = state.cases[acc];
    const input = $("#analyst");
    const name = input.value.trim();
    if (!name) {
      input.setCustomValidity("Informe o seu nome para registrar a decisão.");
      input.reportValidity(); input.focus();
      input.addEventListener("input", () => input.setCustomValidity(""), { once: true });
      return;
    }
    analystName.set(name);
    const acts = c.dossier.proposed_actions;
    const ok = await confirmDialog(approve ? {
      title: `Aprovar ${acts.length} ações no ${caseId(acc)}?`,
      body: `<p>Ao confirmar, em nome de <b>${esc(name)}</b>:</p><ul>${acts.map((a) => `<li>${actionText(a)}${a.amount ? ` (${BRL.format(a.amount)})` : ""}</li>`).join("")}</ul>`,
      ok: "Aprovar e executar", okClass: "",
    } : {
      title: `Rejeitar o ${caseId(acc)}?`,
      body: `<p>Nenhuma das ${acts.length} ações será executada. A rejeição fica registrada em nome de <b>${esc(name)}</b>.</p>`,
      ok: "Rejeitar caso", okClass: "btn-danger",
    });
    if (!ok) return;
    try {
      c.decision = await api(`/api/accounts/${acc}/decision`, { method: "POST", body: JSON.stringify({ approved: approve, analyst_name: name }) });
      toast(approve ? "Decisão registrada: ações executadas." : "Decisão registrada: caso rejeitado.");
      renderCase(); renderQueue(); renderKpis();
      $("#result")?.scrollIntoView({ behavior: "smooth", block: "center" });
    } catch (e) { toast(e.message); }
  }

  async function nextStep(kind, btn) {
    const acc = state.current;
    const c = state.cases[acc];
    btn.disabled = true;
    try {
      if (kind === "notices") {
        c.notices = await api(`/api/accounts/${acc}/notifications`, { method: "POST" });
        toast(`${c.notices.messages.length} avisos redigidos.`);
      } else {
        c.feedback = await api(`/api/accounts/${acc}/feedback`, { method: "POST", body: JSON.stringify({ was_fraud: kind === "fraud" }) });
        toast("Feedback registrado.");
      }
      renderCase();
      $(kind === "notices" ? "#notices" : "#feedback")?.scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (e) { toast(e.message); btn.disabled = false; }
  }

  // ------------------------------------------------------------------ chat do Orchestrate
  function openChat() {
    const cfg = window.SAFEONE_WXO || {};
    if (!cfg.orchestrationID || !cfg.hostURL || !cfg.agentId) { $("#chat-modal").showModal(); return; }
    if (window.wxoLoader) return;
    window.wxOConfiguration = {
      orchestrationID: cfg.orchestrationID, hostURL: cfg.hostURL, rootElementID: "wxo-chat-root",
      deploymentPlatform: cfg.deploymentPlatform || "ibmcloud", crn: cfg.crn,
      chatOptions: { agentId: cfg.agentId, agentEnvironmentId: cfg.agentEnvironmentId },
    };
    const sc = document.createElement("script");
    sc.src = `${cfg.hostURL}/wxochat/wxoLoader.js?embed=true`;
    sc.addEventListener("load", () => window.wxoLoader.init());
    sc.addEventListener("error", () => toast("Não foi possível carregar o chat do Orchestrate."));
    document.head.appendChild(sc);
  }

  // ------------------------------------------------------------------ eventos
  document.addEventListener("click", (ev) => {
    const el = ev.target.closest("[data-account],[data-decide],[data-next],[data-copy]");
    if (!el) return;
    if (el.dataset.account) { openAccount(el.dataset.account); $("#lookup-error").textContent = ""; }
    else if (el.dataset.decide) decide(el.dataset.decide === "approve");
    else if (el.dataset.next) nextStep(el.dataset.next, el);
    else if (el.dataset.copy) {
      const n = state.cases[state.current].notices;
      navigator.clipboard?.writeText(n.display_text).then(() => toast("Avisos copiados."), () => toast("Não foi possível copiar."));
    }
  });
  $("#lookup").addEventListener("submit", (ev) => {
    ev.preventDefault();
    const v = $("#lookup-input").value.trim().toUpperCase();
    if (!ACC_RE.test(v)) { $("#lookup-error").textContent = "Use o formato ACC-000000."; return; }
    $("#lookup-error").textContent = "";
    openAccount(v);
  });
  $("#btn-scan").addEventListener("click", () => { state.cases = {}; state.flows = {}; state.current = null; loadScan().then(() => toast("Varredura concluída.")); });
  $("#chat-fab").addEventListener("click", openChat);

  loadScan();
})();
