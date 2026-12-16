// Área Logada do Cliente (minha-conta.html):
// Edição de Nome, WhatsApp e Endereço, histórico de consentimento e Autoatendimento LGPD (Exportar / Excluir Conta).

import { $, h, clear, toast } from "./dom.js";
import { maskPhone, maskCep, maskCpf, dateTime, money, onlyDigits } from "./format.js";
import {
  fetchCurrentUser,
  updateMyProfile,
  logoutAccount,
  exportMyLgpdData,
  deleteMyAccount,
  fetchMyOrders,
} from "./auth-client.js";
import * as store from "./store.js";
import { bindCepLookup } from "./cep-client.js";

function populateForm(user) {
  $("#me-name").value = user.name || "";
  $("#me-email").value = user.email || "";
  const cpfInp = $("#me-cpf");
  if (cpfInp) {
    if (user.cpfMasked) {
      cpfInp.value = user.cpfMasked;
      cpfInp.disabled = true;
    } else {
      cpfInp.value = "";
      cpfInp.disabled = false;
      cpfInp.placeholder = "000.000.000-00 (opcional para concluir agora)";
    }
  }
  $("#me-phone").value = maskPhone(user.phone || "");

  const addr = user.address || {};
  $("#me-cep").value = addr.cep || "";
  $("#me-city").value = addr.city || "";
  $("#me-street").value = addr.street || "";
  $("#me-number").value = addr.number || "";
  $("#me-complement").value = addr.complement || "";
  $("#me-district").value = addr.district || "";
  $("#me-uf").value = addr.uf || "PR";

  const consentBox = clear($("#me-consents"));
  for (const c of user.consents || []) {
    consentBox.append(
      h("li", { class: "field__hint" },
        `Aceite registrado em ${dateTime(c.accepted_at)} (Termos ${c.terms_version} | LGPD ${c.lgpd_version})`)
    );
  }
}

// Pedidos vinculados à conta no servidor (mesmo se o e-mail do checkout for outro)
const accountOrderIds = new Set();

function renderMyOrders(user) {
  const wrap = clear($("#me-orders"));
  const emailLower = (user.email || "").toLowerCase();
  const list = store.orders().filter((o) => accountOrderIds.has(o.id) || (o.customer?.email || "").toLowerCase() === emailLower);

  if (!list.length) {
    wrap.append(
      h("p", { class: "muted", text: "Você ainda não possui pedidos vinculados a esta conta." }),
      h("a", { class: "btn btn--sm btn--ghost", href: "/loja.html", style: "margin-top:0.75rem" }, "Ir para a loja")
    );
    return;
  }

  for (const o of list) {
    wrap.append(
      h("div", { class: "cart-item", style: "grid-template-columns:1fr auto;align-items:center" },
        h("div", {},
          h("strong", { text: `Pedido ${o.id}` }),
          h("p", { class: "cart-item__opts", text: `${dateTime(o.createdAt)} · ${store.STATUS[o.status]?.label || o.status}` }),
          h("p", { class: "price", style: "font-size:var(--t-md);margin-top:0.2rem", text: money(o.totals.total) })),
        h("a", { class: "btn btn--sm btn--ghost", href: `/pedido.html?id=${encodeURIComponent(o.id)}` }, "Acompanhar"))
    );
  }
}

async function init() {
  const user = await fetchCurrentUser({ force: true });
  if (!user) {
    location.href = "/conta.html?next=/minha-conta.html";
    return;
  }

  $("#me-greeting").textContent = `Olá, ${user.name.split(" ")[0]}!`;
  populateForm(user);
  renderMyOrders(user);
  fetchMyOrders()
    .then((serverOrders) => {
      serverOrders.forEach((o) => accountOrderIds.add(o.id));
      store.mergeServerOrders(serverOrders);
      renderMyOrders(user);
    })
    .catch(() => {
      // Sem servidor (demonstração estática): mantém os pedidos deste navegador
    });

  $("#me-phone")?.addEventListener("input", (e) => { e.target.value = maskPhone(e.target.value); });
  $("#me-cpf")?.addEventListener("input", (e) => {
    if (!e.target.disabled) e.target.value = maskCpf(e.target.value);
  });
  bindCepLookup({
    cepSelector: "#me-cep",
    streetSelector: "#me-street",
    districtSelector: "#me-district",
    citySelector: "#me-city",
    ufSelector: "#me-uf",
    numberSelector: "#me-number",
  });

  $("#profile-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $("#profile-save");
    btn.disabled = true;
    try {
      const cpfField = $("#me-cpf");
      const cpfRaw = cpfField && !cpfField.disabled ? onlyDigits(cpfField.value) : "";
      const updated = await updateMyProfile({
        name: $("#me-name").value.trim(),
        phone: $("#me-phone").value.trim(),
        ...(cpfRaw ? { cpf: cpfRaw } : {}),
        address: {
          cep: $("#me-cep").value.trim(),
          city: $("#me-city").value.trim(),
          street: $("#me-street").value.trim(),
          number: $("#me-number").value.trim(),
          complement: $("#me-complement").value.trim(),
          district: $("#me-district").value.trim(),
          uf: $("#me-uf").value.trim().toUpperCase(),
        },
      });
      populateForm(updated);
      toast("Dados e endereço atualizados com sucesso!");
    } catch (err) {
      toast(err.message, "error");
    } finally {
      btn.disabled = false;
    }
  });

  $("#btn-logout-account")?.addEventListener("click", async () => {
    await logoutAccount();
    location.href = "/conta.html";
  });

  $("#btn-export-lgpd")?.addEventListener("click", async () => {
    try {
      const data = await exportMyLgpdData();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json;charset=utf-8" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `meus-dados-lgpd-thais-de-paula-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(a.href);
      toast("Arquivo de portabilidade LGPD baixado!");
    } catch (err) {
      toast(err.message, "error");
    }
  });

  const delDialog = $("#delete-dialog");
  const isGoogleNoPass = user.hasPassword === false;
  if (isGoogleNoPass) {
    const delHint = $("#delete-dialog .dialog__body > p");
    const delLbl = $('label[for="del-password"]');
    const delInp = $("#del-password");
    if (delHint) delHint.textContent = "Esta ação revoga seu consentimento e apaga permanentemente seu cadastro, endereço e sessões ativas. Digite EXCLUIR abaixo para confirmar:";
    if (delLbl) delLbl.textContent = "Digite EXCLUIR para confirmar *";
    if (delInp) {
      delInp.type = "text";
      delInp.placeholder = "EXCLUIR";
      delInp.autocomplete = "off";
    }
  }
  $("#btn-open-delete")?.addEventListener("click", () => delDialog?.showModal());
  $("#btn-cancel-delete")?.addEventListener("click", () => delDialog?.close());

  $("#delete-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const val = ($("#del-password").value || "").trim();
    if (!val) return;
    if (isGoogleNoPass && val.toUpperCase() !== "EXCLUIR") {
      $("#del-error").textContent = "Digite exatamente EXCLUIR para confirmar.";
      return;
    }
    try {
      await deleteMyAccount(isGoogleNoPass ? { confirmDelete: true } : val);
      delDialog?.close();
      toast("Sua conta e seus dados pessoais foram excluídos.");
      setTimeout(() => { location.href = "/"; }, 900);
    } catch (err) {
      $("#del-error").textContent = err.message;
      toast(err.message, "error");
    }
  });
}

init();
