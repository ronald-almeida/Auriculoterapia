/* =========================================================================
   Lógica do checkout (frontend). Não há nenhuma chave de API aqui —
   as chamadas vão para /api/* (serverless da Vercel), que guarda a chave.

   Persistência: o PIX gerado fica salvo no navegador (localStorage) por
   10 minutos. Se o cliente sair e voltar, o PIX reaparece com o tempo
   restante. Ao expirar sem pagamento, mostra os botões para gerar de novo
   (mesmos dados) ou trocar os dados.
   ========================================================================= */
(function () {
  const CFG = window.CHECKOUT_CONFIG;
  const STORAGE_KEY = "pix_checkout_state";

  const brl = (n) =>
    n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

  /* ---------------- Estado persistido ---------------- */
  function saveState(state) {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (_) {}
  }
  function loadState() {
    try { return JSON.parse(localStorage.getItem(STORAGE_KEY)); } catch (_) { return null; }
  }
  function clearState() {
    try { localStorage.removeItem(STORAGE_KEY); } catch (_) {}
  }

  /* ---------------- Monta a tela ---------------- */
  document.getElementById("brand-name").textContent = CFG.brandName;
  const logo = document.getElementById("brand-logo");
  logo.src = CFG.brandLogo;
  logo.onerror = () => (logo.style.display = "none");

  document.getElementById("product-name").textContent = CFG.product.name;
  document.getElementById("product-description").textContent = CFG.product.description;
  const pImg = document.getElementById("product-image");
  pImg.src = CFG.product.image;
  pImg.onerror = () => (pImg.style.visibility = "hidden");

  const bumpsWrap = document.getElementById("order-bumps");
  CFG.orderBumps.forEach((b) => {
    const label = document.createElement("label");
    label.className = "bump";
    label.innerHTML = `
      <input type="checkbox" data-bump="${b.id}" value="${b.price}" />
      <span class="bump-body">
        <span class="bump-name">${b.name}</span>
        <span class="bump-desc">${b.description}</span>
      </span>
      <span class="bump-price">+ ${brl(b.price)}</span>`;
    bumpsWrap.appendChild(label);
  });

  /* ---------------- Total ---------------- */
  const summaryLines = document.getElementById("summary-lines");
  const summaryTotal = document.getElementById("summary-total");

  function selectedBumps() {
    return [...document.querySelectorAll('input[data-bump]:checked')].map((el) =>
      CFG.orderBumps.find((b) => b.id === el.dataset.bump)
    );
  }
  function currentTotal() {
    return CFG.product.price + selectedBumps().reduce((s, b) => s + b.price, 0);
  }
  function renderSummary() {
    const lines = [
      `<div class="summary-line"><span>${CFG.product.name}</span><span>${brl(CFG.product.price)}</span></div>`,
    ];
    selectedBumps().forEach((b) => {
      lines.push(`<div class="summary-line"><span class="muted">${b.name}</span><span class="muted">${brl(b.price)}</span></div>`);
    });
    summaryLines.innerHTML = lines.join("");
    summaryTotal.textContent = brl(currentTotal());
  }
  bumpsWrap.addEventListener("change", renderSummary);
  renderSummary();

  /* ---------------- Máscaras ---------------- */
  const form = document.getElementById("checkout-form");
  const phone = document.getElementById("phone");
  const doc = document.getElementById("document");

  function maskPhone() {
    let v = phone.value.replace(/\D/g, "").slice(0, 11);
    if (v.length > 6) v = `(${v.slice(0, 2)}) ${v.slice(2, 7)}-${v.slice(7)}`;
    else if (v.length > 2) v = `(${v.slice(0, 2)}) ${v.slice(2)}`;
    else if (v.length > 0) v = `(${v}`;
    phone.value = v;
  }
  function maskDoc() {
    let v = doc.value.replace(/\D/g, "").slice(0, 11);
    v = v.replace(/(\d{3})(\d)/, "$1.$2").replace(/(\d{3})(\d)/, "$1.$2").replace(/(\d{3})(\d{1,2})$/, "$1-$2");
    doc.value = v;
  }
  phone.addEventListener("input", maskPhone);
  doc.addEventListener("input", maskDoc);

  function validaCPF(cpf) {
    cpf = cpf.replace(/\D/g, "");
    if (cpf.length !== 11 || /^(\d)\1{10}$/.test(cpf)) return false;
    let s = 0;
    for (let i = 0; i < 9; i++) s += +cpf[i] * (10 - i);
    let r = (s * 10) % 11; if (r === 10) r = 0;
    if (r !== +cpf[9]) return false;
    s = 0;
    for (let i = 0; i < 10; i++) s += +cpf[i] * (11 - i);
    r = (s * 10) % 11; if (r === 10) r = 0;
    return r === +cpf[10];
  }

  /* ---------------- Modal ---------------- */
  const modal = document.getElementById("pix-modal");
  const pendingBox = document.getElementById("pix-pending");
  const approvedBox = document.getElementById("pix-approved");
  const expiredBox = document.getElementById("pix-expired");
  const submitBtn = document.getElementById("submit-btn");
  const btnLabel = submitBtn.querySelector(".pay-btn-label");
  let pollTimer = null, countdownTimer = null;

  function showBox(which) {
    pendingBox.hidden = which !== "pending";
    approvedBox.hidden = which !== "approved";
    expiredBox.hidden = which !== "expired";
  }

  /* Abre o modal a partir de um estado salvo (novo ou restaurado) */
  function openPix(state) {
    modal.hidden = false;
    document.getElementById("pix-amount").textContent = brl(state.amount);
    document.getElementById("pix-qr").src = state.qrImage || "";
    document.getElementById("pix-emv").value = state.emv || "";

    const remaining = Math.round((state.expiresAt - Date.now()) / 1000);
    if (remaining <= 0) {
      showBox("expired");
      return;
    }
    showBox("pending");
    startCountdown(remaining);
    startPolling(state.transactionId);
  }

  function closePix() {
    modal.hidden = true;
    clearInterval(pollTimer);
    clearInterval(countdownTimer);
  }
  document.getElementById("pix-close").addEventListener("click", closePix);

  document.getElementById("pix-copy-btn").addEventListener("click", () => {
    const emv = document.getElementById("pix-emv");
    emv.select();
    navigator.clipboard?.writeText(emv.value);
    const btn = document.getElementById("pix-copy-btn");
    btn.textContent = "Copiado!";
    setTimeout(() => (btn.textContent = "Copiar"), 2000);
  });

  function startCountdown(seconds) {
    clearInterval(countdownTimer);
    const el = document.getElementById("pix-timer");
    let left = seconds;
    const tick = () => {
      const m = String(Math.floor(left / 60)).padStart(2, "0");
      const s = String(Math.max(left % 60, 0)).padStart(2, "0");
      el.textContent = `${m}:${s}`;
      if (left-- <= 0) {
        clearInterval(countdownTimer);
        clearInterval(pollTimer);
        showBox("expired"); // expirou sem pagamento -> botões de regerar / trocar dados
      }
    };
    tick();
    countdownTimer = setInterval(tick, 1000);
  }

  function startPolling(transactionId) {
    clearInterval(pollTimer);
    if (!transactionId) return;
    pollTimer = setInterval(async () => {
      try {
        const res = await fetch("/api/payment-status?id=" + encodeURIComponent(transactionId));
        const data = await res.json();
        if (data.paid) {
          clearInterval(pollTimer);
          clearInterval(countdownTimer);
          clearState();
          showBox("approved");
        }
      } catch (_) {}
    }, CFG.statusPollIntervalMs);
  }

  /* ---------------- Criação do PIX (reutilizável) ---------------- */
  async function createPayment(customer, bumpIds) {
    const amount = Number(currentTotal().toFixed(2));
    const res = await fetch("/api/create-payment", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        amount,
        customerName: customer.name,
        customerEmail: customer.email,
        customerPhone: customer.phone,
        customerDocument: customer.document,
        bumps: bumpIds,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Falha ao gerar o PIX.");

    const state = {
      transactionId: data.transactionId,
      emv: data.emv,
      qrImage: data.qrImage,
      amount,
      expiresAt: Date.now() + CFG.pixExpireSeconds * 1000,
      customer,
      bumps: bumpIds,
    };
    saveState(state);
    return state;
  }

  /* ---------------- Submit do formulário ---------------- */
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const customer = {
      name: form.name.value.trim(),
      email: form.email.value.trim(),
      phone: phone.value.replace(/\D/g, ""),
      document: doc.value.replace(/\D/g, ""),
    };

    let ok = true;
    const mark = (el, cond) => { el.classList.toggle("invalid", !cond); if (!cond) ok = false; };
    mark(form.name, customer.name.length >= 3);
    mark(form.email, /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(customer.email));
    mark(phone, customer.phone.length >= 10);
    mark(doc, validaCPF(customer.document));
    if (!ok) return;

    submitBtn.disabled = true;
    btnLabel.textContent = "Gerando PIX...";
    try {
      const state = await createPayment(customer, selectedBumps().map((b) => b.id));
      openPix(state);
    } catch (err) {
      alert(err.message || "Erro ao processar. Tente novamente.");
    } finally {
      submitBtn.disabled = false;
      btnLabel.textContent = "Pagar com PIX";
    }
  });

  /* ---------------- Botões do estado "expirado" ---------------- */
  document.getElementById("pix-regen-same").addEventListener("click", async (ev) => {
    const btn = ev.currentTarget;
    const saved = loadState();
    if (!saved) { closePix(); return; }
    btn.disabled = true;
    btn.textContent = "Gerando...";
    try {
      const state = await createPayment(saved.customer, saved.bumps || []);
      openPix(state);
    } catch (err) {
      alert(err.message || "Erro ao gerar novamente.");
    } finally {
      btn.disabled = false;
      btn.textContent = "Gerar novamente (mesmos dados)";
    }
  });

  document.getElementById("pix-change-data").addEventListener("click", () => {
    clearState();
    closePix();
    // leva o cliente de volta ao formulário já preenchido para editar
    prefillForm(loadState());
    form.name.focus();
  });

  /* ---------------- Prefill do formulário ---------------- */
  function prefillForm(state) {
    if (!state || !state.customer) return;
    form.name.value = state.customer.name || "";
    form.email.value = state.customer.email || "";
    phone.value = state.customer.phone || "";
    doc.value = state.customer.document || "";
    maskPhone(); maskDoc();
    (state.bumps || []).forEach((id) => {
      const el = document.querySelector(`input[data-bump="${id}"]`);
      if (el) el.checked = true;
    });
    renderSummary();
  }

  /* ---------------- Restaura ao carregar a página ---------------- */
  (function restore() {
    const state = loadState();
    if (!state) return;
    prefillForm(state);
    // Se ainda não expirou, reabre o PIX com o tempo restante; se expirou,
    // reabre no estado "expirado" com os botões de regerar / trocar dados.
    openPix(state);
  })();
})();
