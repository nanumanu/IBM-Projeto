/* ==========================================================================
   SafeOne AI no grafo: chat com o agente SafeOne (watsonx Orchestrate)
   - A pergunta vai ao servidor do console (/api/watson/chat), que fala com o
     Orchestrate; a API key nunca chega ao navegador.
   - As contas citadas na resposta acendem no grafo e viram atalhos clicáveis.
   - Atalhos: investigar, rastro do dinheiro, hipóteses legítimas, consulta em
     linguagem natural e recalibração dos pesos (fraude / legítimo).
   ========================================================================== */
(function () {
  "use strict";

  const $ = (s) => document.querySelector(s);
  const aiLoadingDots = '<span class="ai-loading-dots" aria-hidden="true"><span></span><span></span><span></span></span>';
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const NUM = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 });
  const ACC_RE = /\bACC-\d{3,6}\b/g;
  const grafo = () => window.SafeOneGrafo;
  const analystName = () => {
    try {
      return localStorage.getItem("safeone.analyst_name") || "";
    } catch {
      return "";
    }
  };

  const chat = { threadId: null, busy: false, configured: null };
  const panel = $("#watson-panel");
  const list = $("#watson-messages");
  const input = $("#watson-input");
  const header = panel.querySelector(".watson-head");
  let drag = null;

  function movePanel(left, top) {
    const bounds = panel.getBoundingClientRect();
    panel.style.left = `${Math.max(0, Math.min(left, window.innerWidth - bounds.width))}px`;
    panel.style.top = `${Math.max(0, Math.min(top, window.innerHeight - bounds.height))}px`;
    panel.style.right = "auto";
    panel.style.bottom = "auto";
  }

  header.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !event.isPrimary || event.target.closest("button, a, input, textarea")) return;
    const bounds = panel.getBoundingClientRect();
    drag = { pointerId: event.pointerId, x: event.clientX - bounds.left, y: event.clientY - bounds.top };
    header.setPointerCapture(event.pointerId);
    header.classList.add("dragging");
    event.preventDefault();
  });
  header.addEventListener("pointermove", (event) => {
    if (drag?.pointerId === event.pointerId) movePanel(event.clientX - drag.x, event.clientY - drag.y);
  });
  function endDrag(event) {
    if (drag?.pointerId !== event.pointerId) return;
    drag = null;
    header.classList.remove("dragging");
  }
  header.addEventListener("pointerup", endDrag);
  header.addEventListener("pointercancel", endDrag);
  header.addEventListener("lostpointercapture", endDrag);
  window.addEventListener("resize", () => {
    if (!panel.hidden && panel.style.left) {
      const bounds = panel.getBoundingClientRect();
      movePanel(bounds.left, bounds.top);
    }
  });

  // ------------------------------------------------------------------ Mensagens
  // Markdown simples da resposta do agente: negrito, código, listas e tabelas.
  function renderMarkdown(text) {
    const lines = esc(text).replace(/[█▓▒░▉▊▋▌▍▎▏■□]+/g, "").split(/\r?\n/);
    const out = [];
    let table = [];
    const inline = (s) =>
      s
        .replace(/&lt;br\s*\/?&gt;/gi, "<br>")
        .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
        .replace(/`([^`]+)`/g, "<code>$1</code>")
        .replace(ACC_RE, (id) => `<button type="button" class="watson-acc" data-watson-acc="${id}">${id}</button>`);
    const flushTable = () => {
      if (!table.length) return;
      const rows = table;
      const cells = (row) => row.replace(/^\||\|$/g, "").split("|").map((cell) => cell.trim());
      const headings = cells(rows[0]).map((heading) => heading.replace(/\*\*/g, "").toLocaleLowerCase("pt-BR"));
      if (headings.length === 3 && headings[0] === "sinal" && headings[1] === "intensidade" && headings[2] === "evidência") {
        const signals = rows.slice(1).map(cells);
        if (signals.length && signals.every((signal) => signal.length === 3)) {
          out.push(`<div class="watson-signals">${signals.map(([name, strength, evidence]) => {
            const value = strength.replace(/[█▓▒░▉▊▋▌▍▎▏■□]+/g, "").trim();
            return `<div class="watson-signal"><div class="watson-signal-head"><strong>${inline(name)}</strong>${value ? `<span class="watson-signal-strength">${inline(value)}</span>` : ""}</div><p>${inline(evidence)}</p></div>`;
          }).join("")}</div>`);
          table = [];
          return;
        }
      }
      out.push(
        `<div class="watson-table-wrap"><table class="watson-table">${rows
          .map((r, i) => {
            const cells = r.replace(/^\||\|$/g, "").split("|").map((c) => inline(c.trim()));
            const tag = i === 0 ? "th" : "td";
            return `<tr>${cells.map((c) => `<${tag}>${c}</${tag}>`).join("")}</tr>`;
          })
          .join("")}</table></div>`
      );
      table = [];
    };
    for (const line of lines) {
      if (/^\s*\|.*\|\s*$/.test(line)) {
        if (!/^\s*\|?[\s:|-]+\|?\s*$/.test(line)) table.push(line.trim());
        continue;
      }
      flushTable();
      if (/^\s*\d+(?:[.,]\d+)?%?\s*$/.test(line)) {
        const value = line.trim();
        if (!out.length || !out[out.length - 1].includes(value.replace(/%$/, ""))) out.push(`<p>${inline(value)}</p>`);
        continue;
      }
      if (/^\s*#{1,6}\s/.test(line)) out.push(`<p class="watson-h">${inline(line.replace(/^\s*#{1,6}\s/, ""))}</p>`);
      else if (/^\s*[-*•]\s/.test(line)) out.push(`<p class="watson-li">${inline(line.replace(/^\s*[-*•]\s/, ""))}</p>`);
      else if (line.trim()) out.push(`<p>${inline(line)}</p>`);
    }
    flushTable();
    return out.join("");
  }

  function addMessage(role, html) {
    const el = document.createElement("div");
    el.className = `watson-msg watson-${role}`;
    el.innerHTML = html;
    list.appendChild(el);
    list.scrollTop = list.scrollHeight;
    return el;
  }

  function setBusy(on) {
    chat.busy = on;
    $("#watson-send").disabled = on;
    $("#watson-send").innerHTML = on ? `Enviando ${aiLoadingDots}` : "Enviar";
    panel.classList.toggle("is-busy", on);
  }

  // ------------------------------------------------------------------ Envio
  async function send(text, { onReply } = {}) {
    const message = text.trim();
    if (!message || chat.busy) return null;
    addMessage("user", esc(message));
    const pending = addMessage("agent", `<span class="watson-typing">SafeOne AI está analisando ${aiLoadingDots}</span>`);
    setBusy(true);

    try {
      const navigation = /\b(?:abrir|abra|abre|acesse|acessar|acessa|ir|vou|vamos|vá|vai|levar|leve|leva|levar-me|mostre|mostrar|mostra|encontre|encontrar|encontra|localize|localizar|localiza|encontrar-me)\b/i.test(message)
        && /\b(?:caso|conta|grafo|acc-\d|caso-\d)/i.test(message);
      if (navigation) {
        const response = await fetch("/api/watson/navigate", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message }) });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.detail || `Erro ${response.status}`);
        if (result.account_id) {
          await grafo().open(result.account_id);
          pending.innerHTML = renderMarkdown(`Abrindo o grafo da conta ${result.account_id}.`);
        } else {
          pending.innerHTML = renderMarkdown(result.message || "Não encontrei um caso correspondente.");
          if (result.options?.length) {
            pending.insertAdjacentHTML("beforeend", `<p class="watson-note">Escolha um caso: ${result.options.map((option) => `<button type="button" class="watson-acc" data-watson-open="${esc(option.account_id)}">${esc(option.account_id)} · ${esc(option.holder)} · score ${NUM.format(option.score)}</button>`).join(" ")}</p>`);
          }
        }
        return result;
      }
      const res = await fetch("/api/watson/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message,
          thread_id: chat.threadId,
          focus_account: grafo()?.current() || null,
          selected_account: grafo()?.selected() || null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || `Erro ${res.status}`);
      chat.threadId = data.thread_id || chat.threadId;
      pending.innerHTML = renderMarkdown(data.text);

      const inGraph = (data.accounts || []).filter((id) => grafo()?.hasNode(id));
      if (inGraph.length) {
        grafo().highlight(inGraph);
        pending.insertAdjacentHTML(
          "beforeend",
          `<p class="watson-note">Destacado no grafo: ${inGraph.map((id) => `<button type="button" class="watson-acc" data-watson-acc="${id}">${id}</button>`).join(" ")} <button type="button" class="watson-link" data-watson-clear>limpar</button></p>`
        );
      }
      if (onReply) await onReply(data, pending);
      return data;
    } catch (err) {
      pending.innerHTML = `<p class="watson-error">${esc(err.message)}</p>`;
      return null;
    } finally {
      setBusy(false);
      list.scrollTop = list.scrollHeight;
    }
  }

  // ------------------------------------------------------------------ Atalhos
  function targetAccount() {
    return grafo()?.selected() || grafo()?.current() || null;
  }

  const QUICK = {
    investigate: (id) => `Investigue a conta ${id}.`,
    trail: (id) => `Para onde foi o dinheiro da conta ${id}?`,
    hypotheses: (id) =>
      `Para a conta ${id}, quais hipóteses alternativas legítimas poderiam explicar esse padrão (por exemplo aluguel dividido, comércio, folha de pagamento, vaquinha)? ` +
      `Para cada uma, diga qual dado do rastro a apoia ou enfraquece e o que o analista deveria verificar. Não registre nenhuma decisão.`,
  };

  async function recalibrate(id, wasFraud) {
    const prompt = `Registre que a conta ${id} era ${wasFraud ? "fraude" : "legítima (falso positivo)"} e mostre os pesos antes e depois.`;
    await send(prompt, {
      onReply: async (_data, bubble) => {
        // Aplica o mesmo aprendizado no console, para o score do grafo refletir os novos pesos
        try {
          const res = await fetch(`/api/accounts/${encodeURIComponent(id)}/feedback`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ was_fraud: wasFraud, analyst_name: analystName(), comment: "Recalibrado pelo SafeOne AI" }),
          });
          const fb = await res.json();
          if (!res.ok) throw new Error(fb.detail || `Erro ${res.status}`);
          const changes = Object.entries(fb.weight_changes || {})
            .map(([label, c]) => `${esc(label)}: ${NUM.format(c.before)} → ${NUM.format(c.after)}`)
            .join(" · ");
          bubble.insertAdjacentHTML(
            "beforeend",
            `<p class="watson-note">Pesos aplicados no console${fb.score_before != null ? ` · score ${NUM.format(fb.score_before)} → ${NUM.format(fb.score_after_learning)}` : ""}${changes ? `<br>${changes}` : ""}</p>`
          );
          await grafo()?.refresh();
        } catch (err) {
          bubble.insertAdjacentHTML("beforeend", `<p class="watson-error">Não foi possível aplicar os pesos no console: ${esc(err.message)}</p>`);
        }
      },
    });
  }

  // ------------------------------------------------------------------ Painel
  async function openPanel() {
    panel.hidden = false;
    if (panel.style.left) {
      const bounds = panel.getBoundingClientRect();
      movePanel(bounds.left, bounds.top);
    }
    $("#btn-watson").setAttribute("aria-expanded", "true");
    if (chat.configured === null) {
      try {
        const st = await fetch("/api/watson/status").then((r) => r.json());
        chat.configured = st.configured;
      } catch {
        chat.configured = false;
      }
      if (!chat.configured) {
        addMessage(
          "agent",
          `<p class="watson-error">SafeOne AI ainda não configurado neste console.</p><p>Crie <code>console/.env</code> com <code>WXO_API_KEY=&lt;sua API key do Orchestrate&gt;</code> e reinicie o servidor.</p>`
        );
      } else if (!list.children.length) {
        addMessage(
          "agent",
          `<p>Olá! Sou o SafeOne AI. Pergunte sobre a conta aberta no grafo ou use os atalhos acima. As contas que eu citar acendem no grafo.</p>`
        );
      }
    }
    updateTarget();
    input.focus();
  }

  function closePanel() {
    panel.hidden = true;
    $("#btn-watson").setAttribute("aria-expanded", "false");
  }

  function updateTarget() {
    const id = targetAccount();
    $("#watson-target").textContent = id || "nenhuma conta aberta";
    panel.querySelectorAll("[data-watson-quick], [data-watson-weight]").forEach((b) => (b.disabled = !id));
  }

  $("#btn-watson").addEventListener("click", () => (panel.hidden ? openPanel() : closePanel()));
  $("#watson-close").addEventListener("click", closePanel);

  $("#watson-form").addEventListener("submit", (ev) => {
    ev.preventDefault();
    const text = input.value;
    input.value = "";
    send(text);
  });
  input.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && !ev.shiftKey) {
      ev.preventDefault();
      $("#watson-form").requestSubmit();
    }
  });

  panel.addEventListener("click", (ev) => {
    const openCase = ev.target.closest("[data-watson-open]");
    if (openCase) { grafo()?.open(openCase.dataset.watsonOpen); return; }
    const quick = ev.target.closest("[data-watson-quick]");
    if (quick) {
      const id = targetAccount();
      if (id) send(QUICK[quick.dataset.watsonQuick](id));
      return;
    }
    if (ev.target.closest("[data-watson-search]")) {
      input.value = "Quais contas ";
      input.focus();
      return;
    }
    const weight = ev.target.closest("[data-watson-weight]");
    if (weight) {
      const id = targetAccount();
      if (id) recalibrate(id, weight.dataset.watsonWeight === "fraud");
      return;
    }
    const acc = ev.target.closest("[data-watson-acc]");
    if (acc) {
      const id = acc.dataset.watsonAcc;
      if (grafo()?.hasNode(id)) grafo().inspect(id);
      else grafo()?.open(id);
      return;
    }
    if (ev.target.closest("[data-watson-clear]")) grafo()?.clearHighlight();
  });

  // Acompanha mudanças de conta após o carregamento do grafo e ao selecionar um nó.
  document.addEventListener("safeone:account-change", updateTarget);
})();
