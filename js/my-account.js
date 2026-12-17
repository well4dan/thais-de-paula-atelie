// Área Logada do Cliente (minha-conta.html):
// Edição de Nome, WhatsApp e Endereço, histórico de consentimento e Autoatendimento LGPD (Exportar / Excluir Conta).

import { $, h, clear, toast } from "./dom.js";
import { maskPhone, maskCpf, isValidCpf, dateTime, money, onlyDigits } from "./format.js";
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

const PROFILE_FIELDS = ["name", "cpf", "phone", "cep", "city", "street", "number", "district", "uf"];
const VALID_UFS = new Set([
  "AC", "AL", "AP", "AM", "BA", "CE", "DF", "ES", "GO", "MA", "MT", "MS", "MG",
  "PA", "PB", "PR", "PE", "PI", "RJ", "RN", "RS", "RO", "RR", "SC", "SP", "SE", "TO",
]);

function setProfileError(field, message = "") {
  const errEl = $(`#err-me-${field}`);
  const inpEl = $(`#me-${field}`);
  if (errEl) errEl.textContent = message;
  if (inpEl) {
    if (message) inpEl.setAttribute("aria-invalid", "true");
    else inpEl.removeAttribute("aria-invalid");
  }
  return !message;
}

function validateProfileField(field) {
  const inp = $(`#me-${field}`);
  if (!inp) return true;
  const val = (inp.value || "").trim();
  switch (field) {
    case "name":
      return setProfileError("name", val.length < 3 || !val.includes(" ") ? "Informe seu nome e sobrenome completos." : "");
    case "phone": {
      const digits = onlyDigits(val);
      return setProfileError("phone", digits.length < 10 || digits.length > 11 ? "Informe um WhatsApp/telefone válido com DDD." : "");
    }
    case "cpf": {
      if (inp.disabled || !val) return setProfileError("cpf", "");
      return setProfileError("cpf", !isValidCpf(val) ? "CPF inválido. Confira os 11 dígitos." : "");
    }
    case "cep":
      return setProfileError("cep", onlyDigits(val).length !== 8 ? "Informe um CEP válido com 8 dígitos." : "");
    case "street":
      return setProfileError("street", val.length < 3 ? "Informe a rua ou avenida." : "");
    case "number":
      return setProfileError("number", val.length < 1 ? "Informe o número do endereço." : "");
    case "district":
      return setProfileError("district", val.length < 2 ? "Informe o bairro." : "");
    case "city":
      return setProfileError("city", val.length < 2 ? "Informe a cidade." : "");
    case "uf":
      return setProfileError("uf", !VALID_UFS.has(val.toUpperCase()) ? "Selecione uma UF válida (ex.: PR, SP)." : "");
    default:
      return true;
  }
}

function validateProfileForm() {
  let ok = true;
  for (const field of PROFILE_FIELDS) {
    ok = validateProfileField(field) && ok;
  }
  return ok;
}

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
      cpfInp.placeholder = "000.000.000-00 (opcional)";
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

  for (const field of PROFILE_FIELDS) setProfileError(field, "");

  const consentBox = clear($("#me-consents"));
  for (const c of user.consents || []) {
    consentBox.append(
      h("li", { class: "field__hint" },
        `Aceite registrado em ${dateTime(c.accepted_at)} (Termos ${c.terms_version} | LGPD ${c.lgpd_version})`)
    );
  }
}

function renderMyOrders(list, { errorMessage = "" } = {}) {
  const wrap = clear($("#me-orders"));
  if (errorMessage) {
    wrap.append(h("p", { class: "muted", text: errorMessage }));
    return;
  }

  if (!list.length) {
    wrap.append(
      h("p", { class: "muted", text: "Você ainda não realizou pedidos com esta conta." }),
      h("a", { class: "btn btn--sm btn--ghost", href: "/loja.html", style: "margin-top:0.75rem" }, "Ir para a loja")
    );
    return;
  }

  for (const o of list) {
    const itemsSummary = Array.isArray(o.items) && o.items.length
      ? o.items.map((it) => `${it.qty}x ${it.name}`).join(", ")
      : "";
    wrap.append(
      h("div", { class: "cart-item", style: "grid-template-columns:1fr auto;align-items:center" },
        h("div", {},
          h("strong", { text: `Pedido ${o.id}` }),
          h("p", { class: "cart-item__opts", text: `${dateTime(o.createdAt)} · ${store.STATUS[o.status]?.label || o.status}` }),
          itemsSummary ? h("p", { class: "cart-item__opts", text: itemsSummary }) : null,
          h("p", { class: "price", style: "font-size:var(--t-md);margin-top:0.2rem", text: money(o.totals?.total || 0) })),
        h("a", { class: "btn btn--sm btn--ghost", href: `/pedido.html?id=${encodeURIComponent(o.id)}` }, "Acompanhar"))
    );
  }
}

async function init() {
  const user = await fetchCurrentUser({ force: true });
  if (!user) {
    location.replace("/conta.html?next=/minha-conta.html");
    return;
  }

  const loadingEl = $("#me-loading");
  const contentEl = $("#me-content");
  if (loadingEl) loadingEl.hidden = true;
  if (contentEl) contentEl.hidden = false;

  $("#me-greeting").textContent = `Olá, ${user.name.split(" ")[0]}!`;
  populateForm(user);
  clear($("#me-orders")).append(h("p", { class: "muted", text: "Carregando seus pedidos..." }));
  fetchMyOrders()
    .then((serverOrders) => {
      renderMyOrders(serverOrders);
    })
    .catch(() => {
      renderMyOrders([], { errorMessage: "Não foi possível carregar o histórico de pedidos agora." });
    });

  $("#me-phone")?.addEventListener("input", (e) => {
    e.target.value = maskPhone(e.target.value);
    if (e.target.getAttribute("aria-invalid") === "true") validateProfileField("phone");
  });
  $("#me-cpf")?.addEventListener("input", (e) => {
    if (!e.target.disabled) {
      e.target.value = maskCpf(e.target.value);
      if (e.target.getAttribute("aria-invalid") === "true") validateProfileField("cpf");
    }
  });
  $("#me-uf")?.addEventListener("input", (e) => {
    e.target.value = e.target.value.toUpperCase().replace(/[^A-Z]/g, "").slice(0, 2);
    if (e.target.getAttribute("aria-invalid") === "true") validateProfileField("uf");
  });

  for (const field of PROFILE_FIELDS) {
    const inp = $(`#me-${field}`);
    inp?.addEventListener("blur", () => validateProfileField(field));
    if (!["phone", "cpf", "uf"].includes(field)) {
      inp?.addEventListener("input", () => {
        if (inp.getAttribute("aria-invalid") === "true") validateProfileField(field);
      });
    }
  }

  bindCepLookup({
    cepSelector: "#me-cep",
    streetSelector: "#me-street",
    districtSelector: "#me-district",
    citySelector: "#me-city",
    ufSelector: "#me-uf",
    numberSelector: "#me-number",
    onAddressFilled: () => {
      for (const field of ["cep", "street", "district", "city", "uf"]) {
        setProfileError(field, "");
      }
    },
  });

  $("#profile-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!validateProfileForm()) {
      toast("Confira os campos destacados antes de salvar.", "error");
      return;
    }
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
      $("#me-greeting").textContent = `Olá, ${updated.name.split(" ")[0]}!`;
      toast("Dados e endereço atualizados com sucesso!");
    } catch (err) {
      if (err.details) {
        for (const [field, msg] of Object.entries(err.details)) {
          setProfileError(field, msg);
        }
      }
      toast(err.message, "error");
    } finally {
      btn.disabled = false;
    }
  });

  $("#btn-logout-account")?.addEventListener("click", async () => {
    try {
      await logoutAccount();
      store.forgetAdminOrders();
      location.href = "/conta.html";
    } catch (err) {
      toast(err?.message || "Não foi possível sair agora.", "error");
    }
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
  const delPwdInput = $("#del-password");
  const delErrEl = $("#del-error");
  delPwdInput?.addEventListener("input", () => {
    if (delErrEl) delErrEl.textContent = "";
    delPwdInput.removeAttribute("aria-invalid");
  });
  $("#btn-open-delete")?.addEventListener("click", () => {
    if (delErrEl) delErrEl.textContent = "";
    if (delPwdInput) {
      delPwdInput.value = "";
      delPwdInput.removeAttribute("aria-invalid");
    }
    delDialog?.showModal();
  });
  $("#btn-cancel-delete")?.addEventListener("click", () => delDialog?.close());

  $("#delete-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const val = delPwdInput?.value || "";
    if (!val.trim()) {
      if (delErrEl) delErrEl.textContent = "Digite sua senha atual para confirmar a exclusão.";
      delPwdInput?.setAttribute("aria-invalid", "true");
      return;
    }
    const confirmBtn = $("#btn-confirm-delete");
    if (confirmBtn) confirmBtn.disabled = true;
    try {
      await deleteMyAccount(val);
      store.forgetAdminOrders();
      delDialog?.close();
      toast("Sua conta e seus dados pessoais foram excluídos.");
      setTimeout(() => { location.href = "/conta.html"; }, 900);
    } catch (err) {
      if (delErrEl) delErrEl.textContent = err.message;
      delPwdInput?.setAttribute("aria-invalid", "true");
      toast(err.message, "error");
    } finally {
      if (confirmBtn) confirmBtn.disabled = false;
    }
  });
}

init();
