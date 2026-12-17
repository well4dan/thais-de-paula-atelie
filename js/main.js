// Entrada comum a todas as páginas públicas.

import * as store from "./store.js";
import { initCart } from "./cart.js";
import { initMotion } from "./motion.js";
import { fetchCurrentUser, logoutAccount } from "./auth-client.js";
import { h, icon, toast } from "./dom.js";
import { money } from "./format.js";
import { initSiteContent } from "./site-content.js";

function renderLoggedOutAccount(slot) {
  slot.replaceChildren(
    h(
      "a",
      {
        class: "icon-btn account-btn",
        href: "/conta.html",
        "aria-label": "Entrar ou criar conta",
        title: "Entrar ou criar conta",
      },
      icon("user")
    )
  );
}

function renderLoggedInAccount(slot, user) {
  const firstName = String(user?.name || "Cliente").trim().split(/\s+/)[0] || "Cliente";
  const panel = h(
    "div",
    { class: "account-menu__panel", role: "menu", hidden: true },
    h(
      "div",
      { class: "account-menu__head" },
      h("strong", { text: firstName }),
      h("span", { text: user?.email || "" })
    ),
    h(
      "a",
      { class: "account-menu__item", role: "menuitem", href: "/minha-conta.html" },
      icon("user"),
      "Meu perfil"
    )
  );

  const trigger = h(
    "button",
    {
      type: "button",
      class: "icon-btn account-menu__trigger",
      "aria-haspopup": "menu",
      "aria-expanded": "false",
      "aria-label": `Perfil de ${firstName}`,
      title: `Perfil (${firstName})`,
    },
    icon("user"),
    h("span", { class: "account-menu__dot", "aria-hidden": "true" })
  );

  const closeMenu = () => {
    panel.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
  };

  const logoutBtn = h(
    "button",
    {
      type: "button",
      class: "account-menu__item account-menu__item--logout",
      role: "menuitem",
      onclick: async () => {
        logoutBtn.disabled = true;
        try {
          await logoutAccount();
          store.forgetAdminOrders();
          closeMenu();
          renderLoggedOutAccount(slot);
          toast("Você saiu da sua conta.");
          if (location.pathname === "/minha-conta.html") {
            location.href = "/conta.html";
          }
        } catch (err) {
          logoutBtn.disabled = false;
          toast(err?.message || "Não foi possível sair agora.", "error");
        }
      },
    },
    icon("logout"),
    "Sair"
  );
  panel.append(logoutBtn);

  trigger.addEventListener("click", (e) => {
    e.stopPropagation();
    const opening = panel.hidden;
    panel.hidden = !opening;
    trigger.setAttribute("aria-expanded", String(opening));
  });

  document.addEventListener("click", (e) => {
    if (!panel.hidden && !slot.contains(e.target)) closeMenu();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !panel.hidden) closeMenu();
  });

  slot.replaceChildren(trigger, panel);
}

async function initAuthHeader() {
  const actions = document.querySelector(".header-actions");
  if (!actions || actions.querySelector("[data-account-link]")) return;
  const slot = h("div", { class: "account-menu", "data-account-link": "" });
  renderLoggedOutAccount(slot);
  actions.prepend(slot);

  const user = await fetchCurrentUser();
  if (user) {
    renderLoggedInAccount(slot, user);
  }
}

function initMenu() {
  const toggle = document.querySelector(".menu-toggle");
  if (!toggle) return;
  const root = document.documentElement;
  const setOpen = (open) => {
    root.classList.toggle("menu-open", open);
    toggle.setAttribute("aria-expanded", String(open));
    toggle.setAttribute("aria-label", open ? "Fechar menu" : "Abrir menu");
    document.querySelector(".mobile-menu")?.toggleAttribute("inert", !open);
  };
  setOpen(false);
  toggle.addEventListener("click", () => setOpen(!root.classList.contains("menu-open")));
  document.querySelectorAll(".mobile-menu a").forEach((a) => a.addEventListener("click", () => setOpen(false)));
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") setOpen(false);
  });
}

function initDemoBar() {
  const bar = document.querySelector(".demo-bar");
  if (!bar) return;
  const key = "tp:demo-bar-closed:v1";
  try {
    if (localStorage.getItem(key) === "off") bar.hidden = true;
  } catch {
    // Sem localStorage mantém aviso visível
  }
  bar.querySelector(".demo-bar__close")?.addEventListener("click", () => {
    bar.hidden = true;
    try {
      localStorage.setItem(key, "off");
    } catch {
      // Sem localStorage oculta apenas nesta visualização
    }
  });
}

function initHeaderSearch() {
  document.querySelectorAll("[data-header-search]").forEach((el) => {
    el.addEventListener("click", (e) => {
      const searchInput = document.getElementById("shop-search");
      if (searchInput && location.pathname.endsWith("/loja.html")) {
        e.preventDefault();
        searchInput.scrollIntoView({ behavior: "smooth", block: "center" });
        setTimeout(() => searchInput.focus({ preventScroll: true }), 180);
      }
    });
  });
}

function initFreeShippingLabels() {
  const sync = () => {
    const val = money(store.settings().freeShippingMin ?? 19900);
    document.querySelectorAll("[data-free-shipping-min]").forEach((el) => {
      el.textContent = val;
    });
  };
  sync();
  window.addEventListener("storage", sync);
}

function initYear() {
  document.querySelectorAll("[data-year]").forEach((el) => {
    el.textContent = String(new Date().getFullYear());
  });
}

for (const step of [
  () => store.init(),
  initSiteContent,
  initMenu,
  initDemoBar,
  initHeaderSearch,
  initFreeShippingLabels,
  initYear,
  initCart,
  initAuthHeader,
  initMotion,
]) {
  try {
    step();
  } catch (err) {
    console.error("[tp:init]", err);
  }
}
