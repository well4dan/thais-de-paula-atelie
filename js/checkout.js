// Checkout completo com entrega, frete condicional por CEP, cupom com remoção e pagamento simulado.

import { $, $$, h, icon, clear, toast } from "./dom.js";
import { money, maskPhone, maskCpf, isValidCpf, maskCard, maskExpiry, luhnValid, cardBrand, isEmail, onlyDigits, businessDaysLabel } from "./format.js";
import * as store from "./store.js";
import { selectionsSummary } from "./ui.js";
import { fakePixCode, fakeBoletoLine, renderFakeQrSvg, renderBarcode, copyCodeWithFeedback } from "./payment-sim.js";
import { fetchCurrentUser } from "./auth-client.js";
import { bindCepLookup } from "./cep-client.js";

function sanitizeOrderForReceipt(order) {
  if (!order || typeof order !== "object") return null;
  return {
    id: order.id,
    status: order.status,
    leadDays: Number(order.leadDays || 0),
    createdAt: order.createdAt,
    history: Array.isArray(order.history)
      ? order.history.map((hEntry) => ({ at: hEntry?.at, status: hEntry?.status, note: hEntry?.note || "" }))
      : [],
    items: Array.isArray(order.items)
      ? order.items.map((it) => ({
          productId: it?.productId || null,
          name: it?.name || "Produto do pedido",
          image: it?.image || "/img/p-caderno.webp",
          qty: Number(it?.qty || 1),
          unit: Number(it?.unit || 0),
          selections: it?.selections && typeof it.selections === "object" ? { ...it.selections } : {},
          hasPhoto: Boolean(it?.photo && !String(it.photo).startsWith("removida")),
        }))
      : [],
    totals: order.totals || null,
    shipping: {
      method: order.shipping?.method || "retirada",
      carrier: order.shipping?.carrier || "retirada",
      serviceLabel: order.shipping?.serviceLabel || null,
      estimatedDays: Number(order.shipping?.estimatedDays || 0),
      trackingCode: order.shipping?.trackingCode || null,
      trackingUrl: order.shipping?.trackingUrl || null,
    },
    payment: {
      method: order.payment?.method || "pix",
      status: order.payment?.status || "pendente",
      provider: order.payment?.provider || "sandbox_sim",
      checkoutUrl: order.payment?.checkoutUrl || null,
      pixQrPayload: order.payment?.pixQrPayload || null,
      pixQrImage: order.payment?.pixQrImage || null,
      boletoLine: order.payment?.boletoLine || null,
    },
  };
}

function makeIdempotencyKey() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `ck_${crypto.randomUUID().replace(/-/g, "")}`;
  }
  return `ck_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}

const state = {
  shippingMethod: "retirada",
  payMethod: "pix",
  couponCode: "",
  serverCouponError: "",
  serverCouponVerified: false,
  loggedUserHasCpf: false,
  serverShippingQuote: null,
  isSubmitting: false,
  idempotencyKey: makeIdempotencyKey(),
};

function hasValidCep() {
  return onlyDigits($("#c-cep")?.value || "").length === 8;
}

function currentCustomerHint() {
  return {
    email: ($("#c-email")?.value || "").trim(),
    phone: ($("#c-phone")?.value || "").trim(),
  };
}

function currentShippingDestination() {
  return {
    cep: ($("#c-cep")?.value || "").trim(),
    city: ($("#c-city")?.value || "").trim(),
    uf: ($("#c-uf")?.value || "").trim().toUpperCase(),
  };
}

const touchedFields = new Set();

function syncAddressFields() {
  const addr = $("#address-fields");
  const isDelivery = state.shippingMethod === "envio";
  if (addr) addr.hidden = !isDelivery;
  $$("[data-address-req]").forEach((mark) => {
    mark.hidden = !isDelivery;
  });
  const requiredIds = ["c-cep", "c-city", "c-street", "c-number"];
  for (const el of addr ? addr.querySelectorAll("input, select") : []) {
    el.disabled = !isDelivery;
    if (requiredIds.includes(el.id)) {
      if (isDelivery) {
        el.setAttribute("required", "");
        el.setAttribute("aria-required", "true");
      } else {
        el.removeAttribute("required");
        el.removeAttribute("aria-required");
      }
    }
    if (!isDelivery) {
      touchedFields.delete(el.id);
      el.removeAttribute("aria-invalid");
      const err = $(`#err-${el.id}`);
      if (err) err.textContent = "";
    }
  }
}

function syncCouponButtons() {
  const removeBtn = $("#remove-coupon");
  if (removeBtn) {
    removeBtn.hidden = !state.couponCode && !($("#coupon-input")?.value || "").trim();
  }
}

function renderSummary() {
  const box = clear($("#checkout-summary"));
  const cfg = store.settings();
  const cepValid = hasValidCep();
  const dest = state.shippingMethod === "envio" && cepValid ? currentShippingDestination() : null;
  const serverQuote = state.shippingMethod === "envio" && cepValid ? state.serverShippingQuote : null;

  const totals = store.computeTotals({
    couponCode: state.couponCode,
    shippingMethod: state.shippingMethod,
    shippingDestination: dest,
    serverShippingQuote: serverQuote,
    customer: currentCustomerHint(),
    serverCouponError: state.serverCouponError,
    serverCouponVerified: state.serverCouponVerified,
  });

  const shipInfoEl = $("#shipping-quote-info");
  if (shipInfoEl) {
    if (state.shippingMethod !== "envio") {
      shipInfoEl.textContent = "";
    } else if (!cepValid) {
      shipInfoEl.textContent = `Informe um CEP válido (8 dígitos) para calcular valor e prazo de entrega. Frete grátis para envio a partir de ${money(totals.freeShippingMin)} (após desconto).`;
    } else if (totals.shippingQuote && !totals.shippingQuote.pendingCep) {
      const q = totals.shippingQuote;
      const isSim = q.provider === "sandbox_sim";
      const valTxt = q.freeShippingApplied ? `Grátis (a partir de ${money(totals.freeShippingMin)})` : money(q.priceCents);
      const daysTxt = q.estimatedDays
        ? ` | Transporte ${isSim ? "(estimativa de demonstração)" : "estimado"}: ${businessDaysLabel(q.estimatedDays)} após preparo`
        : "";
      shipInfoEl.textContent = `Modalidade identificada: ${q.serviceLabel} - ${valTxt}${daysTxt}.`;
    }
  }

  if (!totals.rows.length) {
    box.append(h("div", { class: "empty" },
      icon("bag"),
      h("h3", { text: "Seu carrinho está vazio" }),
      h("a", { class: "btn btn--plain", href: "/loja.html" }, "Escolher produtos")));
    $("#checkout-submit")?.setAttribute("disabled", "true");
    syncCouponButtons();
    return totals;
  }
  if (!state.isSubmitting) $("#checkout-submit")?.removeAttribute("disabled");

  const list = h("div", {});
  for (const r of totals.rows) {
    const sum = selectionsSummary(r.product, r.item.selections);
    const thumb = h("img", {
      class: "cart-item__img",
      src: r.item.photo || r.product.image,
      alt: r.item.photo ? `Foto enviada para ${r.product.name}` : r.product.name,
      width: 76,
      height: 76,
    });
    thumb.addEventListener("error", () => {
      if (!thumb.dataset.fallbackUsed) {
        thumb.dataset.fallbackUsed = "1";
        thumb.src = "/img/p-caderno.webp";
      }
    });
    list.append(h("div", { class: "cart-item" },
      thumb,
      h("div", {},
        h("p", { class: "cart-item__name", text: `${r.item.qty}x ${r.product.name}` }),
        sum ? h("p", { class: "cart-item__opts", text: sum }) : null,
        h("p", { class: "price", style: "margin-top:0.25rem;font-size:var(--t-md)", text: money(r.total) }))));
  }

  const couponHint = $("#coupon-feedback");
  if (couponHint) {
    couponHint.textContent = totals.couponError || (totals.coupon ? `Cupom ${totals.coupon.code} aplicado (-${money(totals.discount)})!` : "Dica de demonstração: teste o cupom BEMVINDA10");
    couponHint.style.color = totals.couponError ? "var(--danger)" : totals.coupon ? "var(--sage-deep)" : "var(--ink-2)";
  }
  syncCouponButtons();

  const waitingCep = state.shippingMethod === "envio" && (!cepValid || totals.shippingQuote?.pendingCep);
  const deliveryDays = !waitingCep && state.shippingMethod === "envio" ? Number(totals.shippingQuote?.estimatedDays || 0) : 0;
  const deliveryText = waitingCep
    ? "A calcular (informe o CEP)"
    : totals.shipping === 0
      ? state.shippingMethod === "envio"
        ? `Grátis (a partir de ${money(totals.freeShippingMin)})`
        : "Grátis (Retirada no ateliê)"
      : money(totals.shipping);

  const freeMissing = totals.freeShippingMissing;
  const freeRuleText = freeMissing > 0
    ? `Frete grátis para envio em compras a partir de ${money(totals.freeShippingMin)} já considerando descontos (faltam ${money(freeMissing)}).`
    : `Este pedido já atinge o valor mínimo (${money(totals.freeShippingMin)}) com desconto para frete grátis no envio.`;

  const leadElements = [
    h("p", { class: "field__hint", text: `Preparo no ateliê: até ${businessDaysLabel(totals.maxLead)}.` }),
  ];
  if (state.shippingMethod === "envio") {
    if (waitingCep) {
      leadElements.push(h("p", { class: "field__hint", text: "Prazo de transporte: calculado após informar o CEP." }));
    } else {
      const simTag = totals.shippingQuote?.provider === "sandbox_sim" ? " (estimativa de demonstração)" : "";
      leadElements.push(
        h("p", { class: "field__hint", text: `Transporte${simTag}: ${businessDaysLabel(deliveryDays)}.` }),
        h("p", { class: "field__hint", style: "font-weight:600", text: `Prazo total estimado: até ${businessDaysLabel(totals.maxLead + deliveryDays)}.` })
      );
    }
  }
  leadElements.push(h("p", { class: "field__hint", text: freeRuleText }));

  box.append(
    list,
    h("div", { style: "display:grid;gap:0.5rem;padding-top:1rem;border-top:1px solid var(--line)" },
      h("div", { class: "drawer__row" }, h("span", { text: "Subtotal" }), h("span", { text: money(totals.subtotal) })),
      totals.discount > 0 ? h("div", { class: "drawer__row" }, h("span", { text: `Desconto (${totals.coupon?.code || ""})` }), h("span", { text: `- ${money(totals.discount)}` })) : null,
      h("div", { class: "drawer__row" }, h("span", { text: "Entrega" }), h("span", { text: deliveryText })),
      h("div", { class: "drawer__row drawer__row--total" }, h("span", { text: waitingCep ? "Total parcial" : "Total" }), h("span", { text: money(totals.total) })),
      ...leadElements));

  renderPayPanel(totals);
  return totals;
}

function renderPayPanel(totals) {
  const panel = clear($("#pay-panel"));
  if (!panel) return;

  if (state.payMethod === "pix") {
    const code = fakePixCode(totals.total);
    const copyStatus = h("span", { class: "field__hint", id: "pix-copy-status", role: "status", "aria-live": "polite" });
    const fallbackInput = h("input", { class: "input", type: "text", readonly: true, value: code, "aria-label": "Código Pix de teste para cópia manual" });
    const fallbackWrap = h("div", { hidden: true, style: "display:grid;gap:0.25rem" },
      h("span", { class: "field__hint", text: "Selecione e copie o código Pix abaixo (Ctrl+C):" }),
      fallbackInput);
    const copyBtn = h("button", {
      class: "btn btn--sm btn--ghost",
      id: "copy-pix-btn",
      type: "button",
      onclick: () => copyCodeWithFeedback({
        code,
        button: copyBtn,
        statusEl: copyStatus,
        fallbackWrap,
        fallbackInput,
        defaultLabel: "Copiar código Pix",
        copiedLabel: "Código copiado!",
        toastSuccess: "Código Pix de teste copiado!",
      }),
    }, icon("copy"), h("span", { "data-copy-label": "true", text: "Copiar código Pix" }));

    panel.append(h("div", { class: "pay-box", style: "display:grid;grid-template-columns:auto 1fr;gap:1.25rem;align-items:center" },
      renderFakeQrSvg(),
      h("div", { style: "display:grid;gap:0.5rem" },
        h("strong", { text: "Pix simulado com aprovação na hora" }),
        h("p", { class: "field__hint", text: "Este QR é ilustrativo. Ao clicar em confirmar pedido, o pagamento será aprovado automaticamente para demonstração." }),
        h("div", { style: "display:flex;gap:0.6rem;flex-wrap:wrap;align-items:center" }, copyBtn, copyStatus),
        fallbackWrap)));
    return;
  }

  if (state.payMethod === "cartao") {
    panel.append(h("div", { class: "pay-box form-grid" },
      h("div", { class: "full", style: "display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:0.5rem" },
        h("strong", { text: "Cartão de crédito simulado" }),
        h("button", {
          class: "btn btn--sm btn--ghost", type: "button",
          onclick: () => {
            $("#cc-num").value = "4532 0151 1283 0366";
            $("#cc-name").value = "CLIENTE DEMONSTRACAO";
            $("#cc-exp").value = "12/29";
            $("#cc-cvv").value = "123";
            setErr("cc-num", "");
            setErr("cc-name", "");
            toast("Cartão de teste preenchido!");
          },
        }, "Preencher cartão de teste")),
      h("div", { class: "field full" },
        h("label", { for: "cc-num", text: "Número do cartão (use o botão de teste acima)" }),
        h("input", {
          class: "input",
          id: "cc-num",
          type: "text",
          inputmode: "numeric",
          "aria-describedby": "err-cc-num",
          placeholder: "0000 0000 0000 0000",
          autocomplete: "off",
          oninput: (e) => {
            e.target.value = maskCard(e.target.value);
            if (touchedFields.has("cc-num") || e.target.getAttribute("aria-invalid") === "true") validateField("cc-num");
          },
          onblur: () => { touchedFields.add("cc-num"); validateField("cc-num"); },
        }),
        h("span", { class: "field__error", id: "err-cc-num", "aria-live": "polite" })),
      h("div", { class: "field full" },
        h("label", { for: "cc-name", text: "Nome impresso no cartão" }),
        h("input", {
          class: "input",
          id: "cc-name",
          type: "text",
          "aria-describedby": "err-cc-name",
          placeholder: "Como está no cartão",
          autocomplete: "off",
          oninput: (e) => {
            if (touchedFields.has("cc-name") || e.target.getAttribute("aria-invalid") === "true") validateField("cc-name");
          },
          onblur: () => { touchedFields.add("cc-name"); validateField("cc-name"); },
        }),
        h("span", { class: "field__error", id: "err-cc-name", "aria-live": "polite" })),
      h("div", { class: "field" },
        h("label", { for: "cc-exp", text: "Validade (MM/AA)" }),
        h("input", { class: "input", id: "cc-exp", type: "text", inputmode: "numeric", placeholder: "12/29", autocomplete: "off", oninput: (e) => { e.target.value = maskExpiry(e.target.value); } })),
      h("div", { class: "field" },
        h("label", { for: "cc-cvv", text: "Código de segurança" }),
        h("input", { class: "input", id: "cc-cvv", type: "text", inputmode: "numeric", maxLength: 4, placeholder: "123", autocomplete: "off" }))));
    return;
  }

  const line = fakeBoletoLine(totals.total);
  const boletoStatus = h("span", { class: "field__hint", role: "status", "aria-live": "polite" });
  const boletoFallbackInput = h("input", { class: "input", type: "text", readonly: true, value: line, "aria-label": "Linha digitável do boleto simulado" });
  const boletoFallbackWrap = h("div", { hidden: true, style: "display:grid;gap:0.25rem" },
    h("span", { class: "field__hint", text: "Selecione e copie a linha digitável (Ctrl+C):" }),
    boletoFallbackInput);
  const boletoBtn = h("button", {
    class: "btn btn--sm btn--ghost",
    type: "button",
    onclick: () => copyCodeWithFeedback({
      code: line,
      button: boletoBtn,
      statusEl: boletoStatus,
      fallbackWrap: boletoFallbackWrap,
      fallbackInput: boletoFallbackInput,
      defaultLabel: "Copiar linha digitável",
      copiedLabel: "Linha copiada!",
      toastSuccess: "Linha digitável do boleto copiada!",
    }),
  }, icon("copy"), h("span", { "data-copy-label": "true", text: "Copiar linha digitável" }));
  panel.append(h("div", { class: "pay-box", style: "display:grid;gap:0.75rem" },
    h("strong", { text: "Boleto simulado" }),
    renderBarcode(),
    h("code", { style: "font-size:var(--t-xs);word-break:break-all", text: line }),
    h("div", { style: "display:flex;gap:0.6rem;flex-wrap:wrap;align-items:center" }, boletoBtn, boletoStatus),
    boletoFallbackWrap,
    h("p", { class: "field__hint", text: "O pedido nascerá como 'Aguardando pagamento' e você poderá aprová-lo na página do pedido ou no painel admin." })));
}

function setErr(id, msg) {
  const el = $(`#err-${id}`);
  const inp = $(`#${id}`);
  if (el) el.textContent = msg;
  if (inp) {
    if (msg) inp.setAttribute("aria-invalid", "true");
    else inp.removeAttribute("aria-invalid");
  }
  return !msg;
}

function validateField(id) {
  switch (id) {
    case "c-name":
      return setErr("c-name", ($("#c-name")?.value || "").trim().length < 3 ? "Informe seu nome completo." : "");
    case "c-cpf": {
      const cpfDigits = onlyDigits($("#c-cpf")?.value || "");
      return cpfDigits.length > 0
        ? setErr("c-cpf", !isValidCpf(cpfDigits) ? "CPF inválido. Confira os 11 dígitos." : "")
        : setErr("c-cpf", "");
    }
    case "c-email":
      return setErr("c-email", !isEmail(($("#c-email")?.value || "").trim()) ? "Informe um e-mail válido." : "");
    case "c-phone":
      return setErr("c-phone", onlyDigits($("#c-phone")?.value || "").length < 10 ? "Informe um WhatsApp com DDD." : "");
    case "c-cep":
      if (state.shippingMethod !== "envio") return setErr("c-cep", "");
      return setErr("c-cep", onlyDigits($("#c-cep")?.value || "").length !== 8 ? "CEP deve ter 8 dígitos." : "");
    case "c-city":
      if (state.shippingMethod !== "envio") return setErr("c-city", "");
      return setErr("c-city", ($("#c-city")?.value || "").trim().length < 2 ? "Informe a cidade." : "");
    case "c-street":
      if (state.shippingMethod !== "envio") return setErr("c-street", "");
      return setErr("c-street", ($("#c-street")?.value || "").trim().length < 3 ? "Informe a rua." : "");
    case "c-number":
      if (state.shippingMethod !== "envio") return setErr("c-number", "");
      return setErr("c-number", !($("#c-number")?.value || "").trim() ? "Informe o número." : "");
    case "cc-num":
      if (state.payMethod !== "cartao") return setErr("cc-num", "");
      return setErr("cc-num", !luhnValid($("#cc-num")?.value || "") ? "Número inválido. Clique em 'Preencher cartão de teste'." : "");
    case "cc-name":
      if (state.payMethod !== "cartao") return setErr("cc-name", "");
      return setErr("cc-name", ($("#cc-name")?.value || "").trim().length < 3 ? "Informe o titular." : "");
    default:
      return true;
  }
}

function bindLiveValidation(id) {
  const inp = $(`#${id}`);
  if (!inp) return;
  inp.addEventListener("blur", () => {
    touchedFields.add(id);
    validateField(id);
  });
  inp.addEventListener("input", () => {
    if (touchedFields.has(id) || inp.getAttribute("aria-invalid") === "true") {
      validateField(id);
    }
  });
}

function validateForm() {
  const activeIds = ["c-name", "c-cpf", "c-email", "c-phone"];
  if (state.shippingMethod === "envio") activeIds.push("c-cep", "c-city", "c-street", "c-number");
  else {
    setErr("c-cep", "");
    setErr("c-street", "");
    setErr("c-number", "");
    setErr("c-city", "");
  }
  if (state.payMethod === "cartao") activeIds.push("cc-num", "cc-name");

  let ok = true;
  for (const id of activeIds) {
    touchedFields.add(id);
    ok = validateField(id) && ok;
  }
  return ok;
}

async function refreshShippingQuote() {
  if (state.shippingMethod !== "envio" || !hasValidCep()) {
    state.serverShippingQuote = null;
    renderSummary();
    return;
  }
  const dest = currentShippingDestination();
  const baseTotals = store.computeTotals({
    couponCode: state.couponCode,
    shippingMethod: "retirada",
    customer: currentCustomerHint(),
    serverCouponError: state.serverCouponError,
    serverCouponVerified: state.serverCouponVerified,
  });
  const itemsCount = store.cartCount();
  const quote = await store.quoteShippingOnServer({
    method: "envio",
    cep: dest.cep,
    city: dest.city,
    uf: dest.uf,
    itemsCount,
    subtotal: baseTotals.netSubtotal,
  });
  state.serverShippingQuote = quote;
  renderSummary();
}

$("#c-phone")?.addEventListener("input", (e) => { e.target.value = maskPhone(e.target.value); });
$("#c-cpf")?.addEventListener("input", (e) => { e.target.value = maskCpf(e.target.value); });
["c-name", "c-cpf", "c-email", "c-phone", "c-cep", "c-city", "c-street", "c-number"].forEach(bindLiveValidation);
bindCepLookup({
  cepSelector: "#c-cep",
  streetSelector: "#c-street",
  districtSelector: "#c-district",
  citySelector: "#c-city",
  ufSelector: "#c-uf",
  numberSelector: "#c-number",
  onAddressFilled: () => {
    for (const id of ["c-cep", "c-city", "c-street"]) {
      if (touchedFields.has(id) || $(`#${id}`)?.getAttribute("aria-invalid") === "true") {
        validateField(id);
      }
    }
    refreshShippingQuote();
  },
});
$("#c-cep")?.addEventListener("input", () => {
  if (!hasValidCep()) {
    state.serverShippingQuote = null;
    renderSummary();
  }
});
$("#c-city")?.addEventListener("input", () => {
  state.serverShippingQuote = null;
  renderSummary();
});
$("#c-city")?.addEventListener("change", () => refreshShippingQuote());
$("#c-uf")?.addEventListener("change", () => refreshShippingQuote());

$$("[data-ship-method]").forEach((btn) => {
  btn.addEventListener("click", () => {
    state.shippingMethod = btn.dataset.shipMethod;
    $$("[data-ship-method]").forEach((b) => b.setAttribute("aria-pressed", String(b === btn)));
    syncAddressFields();
    refreshShippingQuote();
  });
});

$$("[data-pay-method]").forEach((btn) => {
  btn.addEventListener("click", () => {
    state.payMethod = btn.dataset.payMethod;
    $$("[data-pay-method]").forEach((b) => b.setAttribute("aria-pressed", String(b === btn)));
    renderSummary();
  });
});

async function checkCouponWithServer() {
  state.serverCouponError = "";
  state.serverCouponVerified = false;
  const code = state.couponCode;
  if (!code) {
    await refreshShippingQuote();
    return;
  }
  const baseTotals = store.computeTotals({ shippingMethod: state.shippingMethod });
  const { email, phone } = currentCustomerHint();
  const check = await store.validateCouponOnServer({
    code,
    subtotal: baseTotals.subtotal,
    email,
    phone,
  });
  if (!check.ok) {
    state.serverCouponError = check.message || "Cupom bloqueado para este cadastro.";
  } else if (!check.offline) {
    state.serverCouponVerified = true;
  }
  await refreshShippingQuote();
}

$("#apply-coupon")?.addEventListener("click", () => {
  const code = ($("#coupon-input")?.value || "").trim().toUpperCase();
  if (!code) {
    toast("Digite um código de cupom para aplicar.", "error");
    return;
  }
  state.couponCode = code;
  if ($("#coupon-input")) $("#coupon-input").value = code;
  checkCouponWithServer();
});

$("#remove-coupon")?.addEventListener("click", async () => {
  state.couponCode = "";
  state.serverCouponError = "";
  state.serverCouponVerified = false;
  if ($("#coupon-input")) $("#coupon-input").value = "";
  await refreshShippingQuote();
  toast("Cupom removido.");
});

$("#coupon-input")?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    $("#apply-coupon")?.click();
  }
});

$("#c-email")?.addEventListener("change", () => {
  if (state.couponCode) checkCouponWithServer();
});
$("#c-phone")?.addEventListener("change", () => {
  if (state.couponCode) checkCouponWithServer();
});

$("#checkout-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (state.isSubmitting) return;
  if ($("#c-website")?.value) return;
  if (!validateForm()) {
    toast("Confira os campos destacados.", "error");
    return;
  }

  const cpfInputDigits = onlyDigits($("#c-cpf")?.value || "");
  const customer = {
    name: $("#c-name").value.trim(),
    email: $("#c-email").value.trim(),
    phone: $("#c-phone").value.trim(),
    ...(cpfInputDigits ? { cpf: cpfInputDigits } : {}),
  };

  const shipping = state.shippingMethod === "envio"
    ? {
      method: "envio",
      cep: $("#c-cep").value.trim(),
      street: $("#c-street").value.trim(),
      number: $("#c-number").value.trim(),
      district: $("#c-district").value.trim(),
      city: $("#c-city").value.trim(),
      uf: ($("#c-uf").value.trim() || "PR").toUpperCase(),
    }
    : { method: "retirada" };

  let payment = { method: state.payMethod, status: "aprovado" };
  if (state.payMethod === "cartao") {
    const raw = onlyDigits($("#cc-num").value);
    payment = { method: "cartao", status: "aprovado", brand: cardBrand(raw), last4: raw.slice(-4) };
  } else if (state.payMethod === "boleto") {
    payment = { method: "boleto", status: "pendente" };
  }

  const btnSubmit = $("#checkout-submit");
  state.isSubmitting = true;
  if (btnSubmit) btnSubmit.setAttribute("disabled", "true");
  try {
    const order = await store.createOrder({
      customer,
      shipping,
      payment,
      couponCode: state.couponCode,
      idempotencyKey: state.idempotencyKey,
      serverCouponVerified: state.serverCouponVerified,
    });
    try {
      sessionStorage.setItem("tp:just-ordered", JSON.stringify({
        id: order.id,
        order: sanitizeOrderForReceipt(order),
        at: Date.now(),
      }));
    } catch {
      // Sem sessionStorage segue com redirecionamento
    }
    location.href = `/pedido.html?confirmado=1`;
  } catch (err) {
    if (err.code && String(err.code).startsWith("COUPON")) {
      state.serverCouponError = err.message;
      renderSummary();
    }
    toast(err.message || "Não foi possível concluir o pedido. Tente novamente.", "error");
    state.isSubmitting = false;
    if (btnSubmit) btnSubmit.removeAttribute("disabled");
  }
});

syncAddressFields();
renderSummary();
window.addEventListener("tp:cart", () => {
  state.idempotencyKey = makeIdempotencyKey();
  renderSummary();
});

fetchCurrentUser().then((user) => {
  if (!user) return;
  if ($("#c-name") && !$("#c-name").value) $("#c-name").value = user.name || "";
  if ($("#c-email") && !$("#c-email").value) $("#c-email").value = user.email || "";
  if ($("#c-phone") && !$("#c-phone").value) $("#c-phone").value = maskPhone(user.phone || "");
  if (user.cpfMasked && $("#c-cpf")) {
    state.loggedUserHasCpf = true;
    $("#c-cpf").placeholder = `${user.cpfMasked} (salvo na conta)`;
  }
  if (user.address) {
    if ($("#c-cep") && !$("#c-cep").value) $("#c-cep").value = user.address.cep || "";
    if ($("#c-city") && !$("#c-city").value) $("#c-city").value = user.address.city || "";
    if ($("#c-street") && !$("#c-street").value) $("#c-street").value = user.address.street || "";
    if ($("#c-number") && !$("#c-number").value) $("#c-number").value = user.address.number || "";
    if ($("#c-district") && !$("#c-district").value) $("#c-district").value = user.address.district || "";
    if ($("#c-uf") && !$("#c-uf").value) $("#c-uf").value = user.address.uf || "PR";
    if (state.shippingMethod === "envio") refreshShippingQuote();
  }
});
