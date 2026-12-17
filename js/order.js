// Acompanhamento público de pedido: nunca exibe pedido de exemplo ou dados pessoais sem validação.
// Exige código do pedido + e-mail da compra (exceto confirmação imediata do próprio checkout em sessionStorage).

import { $, h, icon, clear, params } from "./dom.js";
import { money, dateTime, waLink, isEmail, businessDaysLabel } from "./format.js";
import * as store from "./store.js";
import { renderFakeQrSvg, renderBarcode, copyCodeWithFeedback } from "./payment-sim.js";

const STEPS = [
  { key: "aguardando", label: "Pedido recebido" },
  { key: "pago", label: "Pagamento confirmado" },
  { key: "producao", label: "Em produção no ateliê" },
  { key: "pronto", label: "Pronto" },
  { key: "enviado", label: "Enviado ou retirado" },
];

const JUST_ORDERED_TTL_MS = 15 * 60 * 1000;

let lookupState = { code: "", email: "", error: "", prefilledNotice: false };

function sanitizePublicOrder(order) {
  if (!order || typeof order !== "object") return null;
  const items = Array.isArray(order.items)
    ? order.items.map((it) => ({
        productId: it?.productId || null,
        name: it?.name || "Produto do pedido",
        image: it?.image || "",
        qty: Number(it?.qty || 1),
        unit: Number(it?.unit || 0),
        selections: it?.selections && typeof it.selections === "object" ? { ...it.selections } : {},
        hasPhoto: Boolean(it?.hasPhoto || (it?.photo && !String(it.photo).startsWith("removida"))),
        photo: it?.photo && !String(it.photo).startsWith("removida") ? it.photo : null,
      }))
    : [];

  return {
    id: order.id,
    status: order.status,
    leadDays: Number(order.leadDays || 0),
    createdAt: order.createdAt,
    history: Array.isArray(order.history)
      ? order.history.map((entry) => ({
          at: entry?.at,
          status: entry?.status,
          note: entry?.note || "",
        }))
      : [],
    items,
    totals: order.totals
      ? {
          subtotal: Number(order.totals.subtotal || 0),
          discount: Number(order.totals.discount || 0),
          shipping: Number(order.totals.shipping || 0),
          total: Number(order.totals.total || 0),
        }
      : null,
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

function resolveItemThumb(it) {
  if (it?.photo && it.photo !== "removida" && !String(it.photo).startsWith("removida")) {
    return it.photo;
  }
  if (it?.image) return it.image;
  const prod = it?.productId ? store.productById(it.productId) : null;
  return prod?.image || "/img/p-caderno.webp";
}

function itemThumbImg(it) {
  const src = resolveItemThumb(it);
  const img = h("img", {
    class: "cart-item__img",
    src,
    alt: it?.name || "Produto do pedido",
    width: 76,
    height: 76,
  });
  img.addEventListener("error", () => {
    if (!img.dataset.fallbackUsed) {
      img.dataset.fallbackUsed = "1";
      img.src = "/img/p-caderno.webp";
    }
  });
  return img;
}

function buildTimeline(status) {
  const flowIndex = store.STATUS_FLOW.indexOf(status);
  return h("ol", { class: "timeline", "aria-label": "Progresso do pedido" },
    STEPS.map((st, idx) => {
      let cls = "";
      if (status === "cancelado") cls = "";
      else if (idx < flowIndex || status === "concluido") cls = "is-done";
      else if (idx === flowIndex) cls = "is-current";
      return h("li", { class: cls, ...(cls === "is-current" ? { "aria-current": "step" } : {}) }, st.label);
    }));
}

function buildPaymentActionBox(order) {
  const pay = order.payment || {};
  const isWaiting = order.status === "aguardando" || pay.status === "pendente";

  if (!isWaiting) {
    if (pay.checkoutUrl) {
      return h("div", { style: "margin-top:0.75rem" },
        h("a", {
          class: "btn btn--sm btn--ghost",
          href: pay.checkoutUrl,
          target: "_blank",
          rel: "noopener noreferrer",
        }, "Ver comprovante / fatura"));
    }
    return null;
  }

  const children = [h("strong", { text: "Pagamento aguardando confirmação" })];

  if (pay.method === "pix" && pay.pixQrPayload) {
    const qrEl = pay.pixQrImage
      ? h("img", { src: pay.pixQrImage, alt: "QR Code PIX do pedido", width: 156, height: 156, style: "border-radius:10px;background:#fff;padding:0.35rem" })
      : renderFakeQrSvg();
    const pixStatus = h("span", { class: "field__hint", role: "status", "aria-live": "polite" });
    const pixFallbackInput = h("input", { class: "input", type: "text", readonly: true, value: pay.pixQrPayload, "aria-label": "Código PIX para cópia manual" });
    const pixFallbackWrap = h("div", { hidden: true, style: "display:grid;gap:0.25rem" },
      h("span", { class: "field__hint", text: "Selecione e copie o código acima ou abaixo (Ctrl+C):" }),
      pixFallbackInput);
    const pixCopyBtn = h("button", {
      class: "btn btn--sm btn--plain",
      type: "button",
      onclick: () => copyCodeWithFeedback({
        code: pay.pixQrPayload,
        button: pixCopyBtn,
        statusEl: pixStatus,
        fallbackWrap: pixFallbackWrap,
        fallbackInput: pixFallbackInput,
        defaultLabel: "Copiar código PIX (Copia e Cola)",
        copiedLabel: "Código copiado!",
        toastSuccess: "Código PIX Copia e Cola copiado!",
      }),
    }, icon("copy"), h("span", { "data-copy-label": "true", text: "Copiar código PIX (Copia e Cola)" }));
    children.push(
      h("div", { style: "display:flex;flex-wrap:wrap;gap:1rem;align-items:center;margin-top:0.5rem" },
        qrEl,
        h("div", { style: "flex:1;min-width:200px;display:grid;gap:0.5rem" },
          h("code", { style: "font-size:0.75rem;word-break:break-all;background:var(--paper);padding:0.5rem;border-radius:8px;border:1px solid var(--line)", text: pay.pixQrPayload }),
          h("div", { style: "display:flex;gap:0.6rem;flex-wrap:wrap;align-items:center" }, pixCopyBtn, pixStatus),
          pixFallbackWrap))
    );
  }

  if (pay.method === "boleto" && pay.boletoLine) {
    const boletoStatus = h("span", { class: "field__hint", role: "status", "aria-live": "polite" });
    const boletoFallbackInput = h("input", { class: "input", type: "text", readonly: true, value: pay.boletoLine, "aria-label": "Linha digitável do boleto para cópia manual" });
    const boletoFallbackWrap = h("div", { hidden: true, style: "display:grid;gap:0.25rem" },
      h("span", { class: "field__hint", text: "Selecione e copie a linha digitável (Ctrl+C):" }),
      boletoFallbackInput);
    const boletoCopyBtn = h("button", {
      class: "btn btn--sm btn--ghost",
      type: "button",
      onclick: () => copyCodeWithFeedback({
        code: pay.boletoLine,
        button: boletoCopyBtn,
        statusEl: boletoStatus,
        fallbackWrap: boletoFallbackWrap,
        fallbackInput: boletoFallbackInput,
        defaultLabel: "Copiar linha digitável",
        copiedLabel: "Linha copiada!",
        toastSuccess: "Linha digitável do boleto copiada!",
      }),
    }, icon("copy"), h("span", { "data-copy-label": "true", text: "Copiar linha digitável" }));
    children.push(
      h("div", { style: "display:grid;gap:0.5rem;margin-top:0.5rem" },
        renderBarcode(),
        h("code", { style: "font-size:0.78rem;word-break:break-all;background:var(--paper);padding:0.5rem;border-radius:8px;border:1px solid var(--line)", text: pay.boletoLine }),
        h("div", { style: "display:flex;gap:0.6rem;flex-wrap:wrap;align-items:center" }, boletoCopyBtn, boletoStatus),
        boletoFallbackWrap)
    );
  }

  if (pay.checkoutUrl) {
    children.push(
      h("a", {
        class: "btn btn--sm",
        style: "margin-top:0.5rem;width:100%;justify-content:center",
        href: pay.checkoutUrl,
        target: "_blank",
        rel: "noopener noreferrer",
      }, "Pagar ou abrir fatura segura")
    );
  }

  return children.length > 1
    ? h("div", { style: "margin-top:0.75rem;padding-top:0.75rem;border-top:1px solid var(--line);display:grid;gap:0.35rem" }, ...children)
    : null;
}

function renderLookupForm() {
  const root = clear($("#order-root"));
  const promptText = lookupState.prefilledNotice
    ? `Para proteger seus dados pessoais, além do código ${lookupState.code || "do pedido"}, informe o e-mail usado na compra.`
    : "Informe o código do pedido (ex.: TP-2026-0001) e o e-mail usado na compra para visualizar o status atualizado.";
  root.append(
    h("div", { class: "bezel" },
      h("div", { class: "bezel__core checkout-step empty" },
        icon("receipt"),
        h("h1", { class: "section-title", style: "margin-inline:auto", text: "Acompanhar pedido" }),
        h("p", { text: promptText }),
        h("form", {
          id: "order-lookup-form",
          style: "display:flex;gap:0.6rem;flex-wrap:wrap;justify-content:center;margin-top:0.5rem;width:100%;max-width:640px",
          novalidate: true,
          onsubmit: (e) => {
            e.preventDefault();
            lookupOrder(
              ($("#lookup-input")?.value || "").trim().toUpperCase(),
              ($("#lookup-email")?.value || "").trim()
            );
          },
        },
          h("input", {
            class: "input",
            id: "lookup-input",
            type: "text",
            placeholder: "Código (ex.: TP-2026-0001)",
            style: "flex:1;min-width:190px",
            maxLength: 40,
            value: lookupState.code || "",
            "aria-label": "Código do pedido",
            required: true,
          }),
          h("input", {
            class: "input",
            id: "lookup-email",
            type: "email",
            placeholder: "E-mail usado na compra",
            style: "flex:1;min-width:220px",
            maxLength: 160,
            value: lookupState.email || "",
            "aria-label": "E-mail usado na compra",
            required: true,
          }),
          h("button", { class: "btn btn--plain", id: "lookup-submit", type: "submit" }, "Buscar pedido")),
        lookupState.error ? h("p", { class: "field__error", id: "lookup-error", role: "alert", style: "margin-top:0.75rem", text: lookupState.error }) : null))
  );
}

// Consulta pública: exibe somente status, itens, entregas/prazos e totais (sem nome, e-mail, CPF, endereço completo ou telefone)
function renderOrderView(rawOrder, { justCreated = false } = {}) {
  const order = sanitizePublicOrder(rawOrder);
  if (!order) {
    renderLookupForm();
    return;
  }
  const root = clear($("#order-root"));
  const itemsList = h("div", {}, (order.items || []).map((it) => {
    const opts = Object.entries(it.selections || {}).filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join(" | ");
    return h("div", { class: "cart-item" },
      itemThumbImg(it),
      h("div", {},
        h("p", { class: "cart-item__name", text: `${it.qty}x ${it.name}` }),
        opts ? h("p", { class: "cart-item__opts", text: opts }) : null,
        it.hasPhoto ? h("p", { class: "cart-item__opts", text: "Foto personalizada anexada" }) : null,
        it.unit ? h("p", { class: "price", style: "margin-top:0.25rem;font-size:var(--t-md)", text: money(Number(it.unit) * Number(it.qty || 1)) }) : null));
  }));

  const orderHistory = Array.isArray(order.history) ? order.history : [];
  const last = orderHistory[orderHistory.length - 1];
  const cfg = store.settings();
  const waMsg = `Olá, Thaís! Sobre meu pedido ${order.id} no site.`;
  const payBox = buildPaymentActionBox(order);

  const totalsBox = order.totals
    ? h("div", { class: "pay-box", style: "margin-top:0;display:grid;gap:0.5rem" },
        h("h2", { style: "font-size:1.4rem", text: "Resumo financeiro" }),
        h("div", { class: "drawer__row" }, h("span", { text: "Subtotal" }), h("span", { text: money(order.totals.subtotal) })),
        order.totals.discount > 0 ? h("div", { class: "drawer__row" }, h("span", { text: "Desconto" }), h("span", { text: `- ${money(order.totals.discount)}` })) : null,
        h("div", { class: "drawer__row" }, h("span", { text: "Entrega" }), h("span", { text: order.totals.shipping === 0 ? "Grátis" : money(order.totals.shipping) })),
        h("div", { class: "drawer__row drawer__row--total" }, h("span", { text: "Total" }), h("span", { text: money(order.totals.total) })),
        order.payment?.method ? h("p", { class: "field__hint", style: "margin-top:0.4rem", text: `Forma de pagamento: ${String(order.payment.method).toUpperCase()} (${order.payment.status || "pendente"})` }) : null,
        order.shipping?.serviceLabel
          ? h("p", { class: "field__hint", text: `Entrega: ${order.shipping.serviceLabel}${order.shipping.estimatedDays ? ` (estimativa: ${businessDaysLabel(order.shipping.estimatedDays)} após preparo)` : ""}` })
          : h("p", { class: "field__hint", text: order.shipping?.method === "envio" ? "Entrega no endereço informado" : "Retirada combinada pelo WhatsApp" }),
        order.shipping?.trackingCode
          ? h("div", { style: "margin-top:0.35rem;display:flex;flex-wrap:wrap;gap:0.5rem;align-items:center" },
              h("span", { class: "field__hint", text: `Rastreio Loggi: ${order.shipping.trackingCode}` }),
              order.shipping.trackingUrl
                ? h("a", { class: "link-btn", href: order.shipping.trackingUrl, target: "_blank", rel: "noopener noreferrer" }, "Rastrear entrega")
                : null)
          : null,
        payBox)
    : null;

  const parts = [];
  if (justCreated) {
    parts.push(
      h("div", { class: "bezel", style: "margin-bottom:1.25rem;background:linear-gradient(135deg,#e4ecdf,#fff)" },
        h("div", { class: "bezel__core checkout-step", style: "padding:1rem 1.4rem;display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:0.75rem" },
          h("div", {},
            h("strong", { text: `Pedido ${order.id} registrado com sucesso!` }),
            h("p", { class: "field__hint", text: "Guarde seu código de pedido e o e-mail usado na compra para acompanhar o andamento a qualquer momento." })),
          h("a", { class: "btn btn--sm btn--ghost", href: "/loja.html" }, "Voltar para a loja")))
    );
  }
  parts.push(
    h("div", { class: "bezel" },
      h("div", { class: "bezel__core checkout-step" },
        h("div", { style: "display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:1rem" },
          h("div", {},
            h("span", { class: "tag tag--pronta", text: store.STATUS[order.status]?.label || order.status }),
            h("h1", { class: "section-title", style: "margin-top:0.5rem", text: `Pedido ${order.id}` }),
            h("p", { class: "muted", text: `Realizado em ${dateTime(order.createdAt)}${last?.note ? ` | ${last.note}` : ""}` })),
          h("div", { style: "display:flex;gap:0.6rem;flex-wrap:wrap" },
            h("button", {
              class: "btn btn--sm btn--ghost",
              type: "button",
              onclick: () => {
                lookupState = { code: "", email: "", error: "", prefilledNotice: false };
                window.history.replaceState(null, "", "/pedido.html");
                renderLookupForm();
              },
            }, "Consultar outro pedido"),
            h("a", { class: "btn btn--sm", href: waLink(cfg.whatsapp, waMsg), target: "_blank", rel: "noopener noreferrer" },
              icon("whatsapp"), "Falar no WhatsApp"))),
        buildTimeline(order.status),
        h("div", { class: totalsBox ? "checkout-grid" : "", style: "margin-top:1.5rem" },
          h("div", {},
            h("h2", { style: "font-size:1.5rem;margin-bottom:0.75rem", text: "Itens da encomenda" }),
            itemsList),
          totalsBox)))
  );
  root.append(...parts);
}

async function lookupOrder(code, email) {
  lookupState = { code, email, error: "", prefilledNotice: false };
  if (!code || !email || !isEmail(email)) {
    lookupState.error = "Informe o código do pedido e um e-mail válido usado na compra.";
    renderLookupForm();
    return;
  }

  const emailNorm = email.trim().toLowerCase();
  const findLocalMatch = () =>
    store.orders().find(
      (o) =>
        !o.demo &&
        String(o.id || "").toUpperCase() === code &&
        String(o.customer?.email || "").trim().toLowerCase() === emailNorm
    );

  try {
    const res = await fetch(
      `/api/v1/store/orders/${encodeURIComponent(code)}/track?email=${encodeURIComponent(emailNorm)}`,
      { credentials: "same-origin" }
    );
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.order) {
      renderOrderView(data.order);
      return;
    }
    const isStaticOrNoDb =
      (res.status === 404 && !data.code) ||
      res.status === 405 ||
      res.status === 501 ||
      (res.status === 503 && data?.code === "DATABASE_NOT_CONFIGURED");
    if (isStaticOrNoDb) {
      const localMatch = findLocalMatch();
      if (localMatch) {
        renderOrderView(localMatch);
        return;
      }
    }
    lookupState.error = "Pedido não encontrado. Confira o código e o e-mail usados na compra.";
  } catch {
    const localMatch = findLocalMatch();
    if (localMatch) {
      renderOrderView(localMatch);
      return;
    }
    lookupState.error = "Pedido não encontrado. Confira o código e o e-mail usados na compra.";
  }
  renderLookupForm();
}

function bootOrderPage() {
  const q = params();
  const id = String(q.get("id") || "").trim().toUpperCase();
  const confirmed = q.get("confirmado") === "1";

  // Confirmação imediata permitida apenas pela mesma sessão que acabou de finalizar o checkout.
  // URL sozinha (?id=CODIGO) nunca libera dados do pedido sem validação de e-mail.
  if (confirmed) {
    try {
      const raw = sessionStorage.getItem("tp:just-ordered");
      if (raw) {
        const receipt = JSON.parse(raw);
        const receiptId = String(receipt?.id || receipt?.order?.id || "").toUpperCase();
        const ageMs = Date.now() - Number(receipt?.at || 0);
        const matchesId = !id || receiptId === id;
        if (receipt?.order && matchesId && ageMs >= 0 && ageMs <= JUST_ORDERED_TTL_MS) {
          window.history.replaceState(null, "", "/pedido.html");
          renderOrderView(receipt.order, { justCreated: true });
          return;
        }
      }
    } catch {
      // Sem recibo válido em sessionStorage: exige código + e-mail abaixo
    }
  }

  if (id) {
    lookupState.code = id;
    lookupState.prefilledNotice = true;
  }
  renderLookupForm();
}

bootOrderPage();
