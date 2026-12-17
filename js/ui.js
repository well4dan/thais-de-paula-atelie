// Peças de UI reutilizadas na home, loja e produto.

import { h, icon, toast } from "./dom.js";
import { money, businessDaysLabel } from "./format.js";
import * as store from "./store.js";

const DEMO_IMAGE_MAP = {
  "imas-personalizados-com-foto": {
    demoSrc: "/img/p-imas.webp",
    badge: "Foto ilustrativa (demo)",
    note: "Imagem ilustrativa compartilhada na linha de ímãs. Aguardando foto real dos ímãs personalizados com foto da cliente.",
  },
  "dupla-imas-flor-e-coracao": {
    demoSrc: "/img/p-imas.webp",
    badge: "Foto ilustrativa (demo)",
    note: "Imagem ilustrativa compartilhada na linha de ímãs. Aguardando foto real exclusiva desta dupla.",
  },
  "calendario-de-mesa-personalizado": {
    demoSrc: "/img/p-calendario.webp",
    badge: "Foto ilustrativa (demo)",
    note: "Imagem ilustrativa de demonstração (exibe texto 'APRIL 2024' em inglês). A peça real é produzida em português no ano vigente.",
  },
  "calendario-de-mesa-floral-a6": {
    demoSrc: "/img/p-calendario.webp",
    badge: "Foto ilustrativa (demo)",
    note: "Imagem ilustrativa de demonstração (exibe texto 'APRIL 2024' em inglês). A peça real é produzida em português com feriados nacionais.",
  },
  "agenda-diaria-personalizada": {
    demoSrc: "/img/p-agenda.webp",
    badge: "Foto ilustrativa (demo)",
    note: "Imagem ilustrativa de demonstração com nome fictício na capa ('Isabella Rose'). Na sua encomenda gravamos o nome escolhido por você.",
  },
  "agenda-permanente-floral": {
    demoSrc: "/img/p-agenda.webp",
    badge: "Foto ilustrativa (demo)",
    note: "Imagem ilustrativa compartilhada com capa fictícia ('Isabella Rose'). Aguardando foto real do modelo pronta entrega sem nome.",
  },
  "planner-anual-personalizado": {
    demoSrc: "/img/p-planner.webp",
    badge: "Foto ilustrativa (demo)",
    note: "Imagem ilustrativa de demonstração com texto em inglês e nome fictício ('2024 ANNUAL PLANNER / ELEANOR'). Aguardando foto real da cliente.",
  },
  "planner-semanal-de-mesa": {
    demoSrc: "/img/p-planner.webp",
    badge: "Foto ilustrativa (demo)",
    note: "Imagem ilustrativa compartilhada (exibe planner encadernado em vez de bloco semanal de mesa). Aguardando foto real do produto.",
  },
  "livro-do-bebe-e-maternidade": {
    demoSrc: "/img/p-maternidade.webp",
    badge: "Foto ilustrativa (demo)",
    note: "Imagem ilustrativa de demonstração com texto em inglês e nome fictício ('Aurora Lily / BABY JOURNAL'). Aguardando foto real em português.",
  },
  "caderneta-de-saude-do-bebe": {
    demoSrc: "/img/p-maternidade.webp",
    badge: "Foto ilustrativa (demo)",
    note: "Imagem ilustrativa da linha maternidade (exibe livro do bebê em vez da caderneta de saúde). Aguardando foto real da caderneta.",
  },
};

export function demoImageNotice(product) {
  if (!product) return null;
  const entry = DEMO_IMAGE_MAP[product.slug];
  if (!entry) return null;
  if (String(product.image || "").trim() !== entry.demoSrc) return null;
  return entry;
}

export function modeTag(product) {
  return product.mode === "pronta"
    ? h("span", { class: "tag tag--pronta" }, icon("package"), "Pronta entrega")
    : h("span", { class: "tag tag--demanda" }, icon("brush"), "Sob demanda");
}

export function availability(product) {
  const cfg = store.settings();
  if (product.mode === "pronta") {
    if (product.stock <= 0) return "Esgotado";
    return product.stock <= 3
      ? `Últimas ${product.stock} ${product.stock === 1 ? "unidade" : "unidades"}`
      : `Envio em até ${businessDaysLabel(cfg.readyShipDays)}`;
  }
  return `Produção em ${businessDaysLabel(product.leadDays)}`;
}

// Selos: Promoção e Últimas unidades são automáticos; Novidade e Mais vendido vêm do painel
const BADGE_LABELS = { promocao: "Promoção", novidade: "Novidade", mais_vendido: "Mais vendido", ultimas: "Últimas unidades" };

export const isOnSale = (product) => Number(product.compareAtPrice) > Number(product.price);

export function productBadgeKeys(product) {
  const keys = [];
  if (isOnSale(product)) keys.push("promocao");
  for (const badge of product.badges || []) if (BADGE_LABELS[badge]) keys.push(badge);
  if (product.mode === "pronta" && product.stock > 0 && product.stock <= 3) keys.push("ultimas");
  return keys;
}

export function productBadges(product) {
  const keys = productBadgeKeys(product);
  if (!keys.length) return null;
  return h("div", { class: "product-badges" },
    keys.map((key) => h("span", { class: `product-badge product-badge--${key}`, text: BADGE_LABELS[key] })));
}

// Preço com "de / por" quando houver promoção; leitores de tela ouvem "De R$ X por R$ Y"
export function priceBlock(product, { amount = product.price, prefix = null, attrs = {} } = {}) {
  const sale = isOnSale(product) && amount === product.price;
  return h("p", {
    class: `price${sale ? " price--promo" : ""}`,
    "aria-label": sale ? `De ${money(product.compareAtPrice)} por ${money(amount)}` : null,
    ...attrs,
  },
  prefix ? h("small", { text: prefix }) : null,
  sale ? h("span", { class: "price__was", "aria-hidden": "true", text: money(product.compareAtPrice) }) : null,
  money(amount));
}

const hasVariants = (p) => (p.options || []).some((o) => o.type === "select" && o.choices.some((c) => c.delta > 0));

export function productCard(product, { headingLevel = "h3", eager = false } = {}) {
  const line = store.lineBySlug(product.line);
  const url = `/produto.html?p=${encodeURIComponent(product.slug)}`;
  const needsForm = product.options.length > 0;
  const soldOut = product.mode === "pronta" && product.stock <= 0;
  const demoNotice = demoImageNotice(product);

  let action;
  if (soldOut) action = h("span", { class: "tag" }, "Esgotado");
  else if (needsForm) {
    action = h("a", { class: "btn btn--sm btn--ghost product-card__add", href: url, "aria-label": `Personalizar ${product.name}` }, "Personalizar");
  } else {
    action = h("button", {
      class: "btn btn--sm product-card__add", type: "button", "aria-label": `Adicionar ${product.name} ao carrinho`,
      onclick: () => {
        try {
          store.addToCart({ productId: product.id });
          toast(`${product.name} foi para o carrinho.`);
        } catch (err) {
          toast(err.message, "error");
        }
      },
    }, icon("plus"), "Adicionar");
  }

  const cardImg = h("img", {
    src: product.image,
    alt: demoNotice ? `${product.name} — imagem ilustrativa de demonstração` : product.name,
    width: 600,
    height: 600,
    loading: eager ? "eager" : "lazy",
    decoding: "async",
  });
  cardImg.addEventListener("error", () => {
    if (!cardImg.dataset.fallbackUsed) {
      cardImg.dataset.fallbackUsed = "1";
      cardImg.src = "/img/p-caderno.webp";
    }
  });

  return h("article", { class: "bezel product-card", "data-tilt": "" },
    h("div", { class: "bezel__core" },
      h("div", { class: "product-card__media" },
        productBadges(product),
        cardImg,
        demoNotice ? h("span", { class: "product-demo-flag", title: demoNotice.note, text: demoNotice.badge }) : null),
      h("div", { class: "product-card__body" },
        h("div", { class: "product-card__meta" },
          h("span", { class: "product-card__cat", text: line ? line.name : "Ateliê" }),
          modeTag(product)),
        h(headingLevel, { class: "product-card__title" }, h("a", { href: url, text: product.name })),
        h("p", { class: "product-card__meta", text: availability(product) }),
        h("div", { class: "product-card__foot" },
          priceBlock(product, { prefix: hasVariants(product) ? "a partir de" : null }),
          action))));
}

export function selectionsSummary(product, selections) {
  if (!product) return "";
  return (product.options || [])
    .filter((o) => o.type !== "photo" && selections?.[o.id])
    .map((o) => `${o.label.replace(/\s*\(.*\)$/, "")}: ${selections[o.id]}`)
    .join(" | ");
}
