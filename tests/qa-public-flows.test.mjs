// Testes dos fluxos públicos corrigidos no QA (P0-P8):
// Cupom BEMVINDA10 / inválido / mínimo, criação de pedido com recálculo + idempotência,
// acompanhamento por código + e-mail, produto inválido, SEO/sitemap e consistência de páginas.

import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import pg from "pg";

const { handleApiRequest, classifyServerError, sanitizeErrorSummary, clearRateLimitsForTest } = await import("../server/auth-routes.mjs");
const { pool, buildPoolConfig, ensureDatabaseReady } = await import("../server/pg-pool.mjs");
const { PRODUCTS } = await import("../js/data/seed.js");
const { businessDaysLabel } = await import("../js/format.js");

test("Fluxos públicos QA: Cupom, Pedido + Idempotência, Rastreio por E-mail, SEO e Conteúdo", async (t) => {
  await ensureDatabaseReady();
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
    if (url.pathname.startsWith("/api/")) return handleApiRequest(req, res, url);
    res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  t.after(async () => {
    server.close();
    await pool.end().catch(() => {});
  });

  await t.test("QA-1. Cupom BEMVINDA10 válido, cupom inexistente e cupom abaixo do mínimo retornam mensagens claras", async () => {
    clearRateLimitsForTest();
    const okRes = await fetch(`${baseUrl}/api/v1/store/coupons/validate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: "BEMVINDA10", subtotal: 6990, email: `qa.${Date.now()}@exemplo.com.br` }),
    });
    assert.equal(okRes.status, 200);
    const okBody = await okRes.json();
    assert.equal(okBody.ok, true);
    assert.equal(okBody.discount, 699);

    const badRes = await fetch(`${baseUrl}/api/v1/store/coupons/validate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: "NAOEXISTE99", subtotal: 6990 }),
    });
    assert.equal(badRes.status < 500, true);
    const badBody = await badRes.json();
    assert.ok(badBody.message && !badBody.message.includes("Erro interno"));

    const minRes = await fetch(`${baseUrl}/api/v1/store/coupons/validate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: "ATELIE15", subtotal: 5000 }),
    });
    assert.equal(minRes.status, 422);
    const minBody = await minRes.json();
    assert.match(minBody.message, /mínimo|partir/i);
  });

  await t.test("QA-2. Criação de pedido com idempotência, frete grátis considerando cupom e rastreio privado código + e-mail", async () => {
    clearRateLimitsForTest();
    const suffix = String(Date.now()).slice(-5);
    const email = `qa.pedido.${suffix}@exemplo.com.br`;
    const phone = `(43) 99${suffix.slice(0, 3)}-${suffix.slice(1, 5)}`;
    const phoneFree = `(43) 98${suffix.slice(0, 3)}-${suffix.slice(2, 5)}9`;
    const idemKey = `ck_qa_idem_${Date.now()}`;
    const idemKeyFree = `ck_qa_free_${Date.now()}`;
    const orderId = `TP-2026-9${suffix.slice(-3)}`;
    const orderIdFree = `TP-2026-8${suffix.slice(-3)}`;
    let createdOrderId = orderId;
    let createdFreeOrderId = orderIdFree;

    const { rows: beforeStockRows } = await pool.query("SELECT stock FROM public.products WHERE id = 'p02'");
    const initialStock = Number(beforeStockRows[0]?.stock ?? 8);
    if (initialStock < 10) {
      await pool.query("UPDATE public.products SET stock = 12 WHERE id = 'p02'");
    }

    // Produto p02 (R$ 54,90 x 4 = R$ 219,60), com BEMVINDA10 (-10% = R$ 21,96) -> líquido R$ 197,64 < R$ 199,00 -> cobra frete
    const payload = {
      order: {
        id: orderId,
        customer: { name: "Cliente QA Teste", email, phone },
        shipping: { method: "envio", cep: "01310-100", street: "Av Paulista", number: "1000", city: "São Paulo", uf: "SP" },
        payment: { method: "pix", status: "aprovado" },
        coupon: "BEMVINDA10",
        items: [{ productId: "p02", qty: 4, selections: {} }],
      },
      idempotencyKey: idemKey,
    };

    // Produto p02 (R$ 54,90 x 5 = R$ 274,50), com BEMVINDA10 (-10% = R$ 27,45) -> líquido R$ 247,05 >= R$ 199,00 -> frete grátis
    const payloadFree = {
      order: {
        id: orderIdFree,
        customer: { name: "Cliente QA Frete Gratis", email: `qa.free.${suffix}@exemplo.com.br`, phone: phoneFree },
        shipping: { method: "envio", cep: "01310-100", street: "Av Paulista", number: "1000", city: "São Paulo", uf: "SP" },
        payment: { method: "pix", status: "aprovado" },
        coupon: "BEMVINDA10",
        items: [{ productId: "p02", qty: 5, selections: {} }],
      },
      idempotencyKey: idemKeyFree,
    };

    try {
      const r1 = await fetch(`${baseUrl}/api/v1/store/orders`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Idempotency-Key": idemKey },
        body: JSON.stringify(payload),
      });
      assert.equal(r1.status, 201);
      const b1 = await r1.json();
      createdOrderId = b1.order.id;
      assert.equal(b1.order.id, orderId);
      assert.equal(b1.order.totals.subtotal, 5490 * 4);
      assert.equal(b1.order.totals.discount, Math.round((5490 * 4 * 10) / 100));
      assert.equal(b1.order.totals.shipping > 0, true);

      const rFree = await fetch(`${baseUrl}/api/v1/store/orders`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Idempotency-Key": idemKeyFree },
        body: JSON.stringify(payloadFree),
      });
      assert.equal(rFree.status, 201);
      const bFree = await rFree.json();
      createdFreeOrderId = bFree.order.id;
      assert.equal(bFree.order.totals.shipping, 0);

      // Segundo clique com mesma chave retorna 200 deduplicated sem baixar estoque novamente
      const r2 = await fetch(`${baseUrl}/api/v1/store/orders`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Idempotency-Key": idemKey },
        body: JSON.stringify(payload),
      });
      assert.equal(r2.status, 200);
      const b2 = await r2.json();
      assert.equal(b2.deduplicated, true);
      assert.equal(b2.order.id, createdOrderId);

      // Acompanhamento sem e-mail nem telefone deve retornar 404 (nunca expor dados só com o código)
      const trNoAuth = await fetch(`${baseUrl}/api/v1/store/orders/${createdOrderId}/track`);
      assert.equal(trNoAuth.status, 404);

      // Acompanhamento: e-mail correto retorna 200 sem PII (sem nome, e-mail, telefone ou rua) e com imagem válida
      const trOk = await fetch(`${baseUrl}/api/v1/store/orders/${createdOrderId}/track?email=${encodeURIComponent(email)}`);
      assert.equal(trOk.status, 200);
      const trOkBody = await trOk.json();
      assert.equal(trOkBody.order.id, createdOrderId);
      assert.ok(trOkBody.order.items[0].image.startsWith("/img/"));
      const serialized = JSON.stringify(trOkBody);
      assert.equal(serialized.includes(phone), false);
      assert.equal(serialized.includes("Cliente QA Teste"), false);
      assert.equal(serialized.includes("Av Paulista"), false);
      assert.equal(serialized.includes(email), false);

      // Acompanhamento: e-mail errado vs código inexistente retornam exatamente mesmo 404 genérico
      const trWrongEmail = await fetch(`${baseUrl}/api/v1/store/orders/${createdOrderId}/track?email=errado@exemplo.com.br`);
      const trMissingCode = await fetch(`${baseUrl}/api/v1/store/orders/TP-9999-9999/track?email=${encodeURIComponent(email)}`);
      assert.equal(trWrongEmail.status, 404);
      assert.equal(trMissingCode.status, 404);
      const msgWrong = (await trWrongEmail.json()).message;
      const msgMissing = (await trMissingCode.json()).message;
      assert.equal(msgWrong, msgMissing);
    } finally {
      await pool.query("DELETE FROM public.coupon_redemptions WHERE order_id = ANY($1::text[])", [[createdOrderId, createdFreeOrderId]]);
      await pool.query("DELETE FROM public.orders WHERE id = ANY($1::text[])", [[createdOrderId, createdFreeOrderId]]);
      await pool.query("UPDATE public.products SET stock = $1 WHERE id = 'p02'", [Math.max(8, initialStock)]);
      await pool.query(
        "UPDATE public.coupons c SET used_count = (SELECT COUNT(*)::int FROM public.coupon_redemptions cr WHERE cr.coupon_code = c.code)"
      );
    }
  });

  await t.test("QA-3. SEO, Privacidade Rastreio Frontend, Concordância, Imagens Demo e Uniformidade de Páginas", () => {
    const root = process.cwd();
    const sitemap = fs.readFileSync(path.join(root, "sitemap.xml"), "utf8");
    const robots = fs.readFileSync(path.join(root, "robots.txt"), "utf8");

    const typoDomain = ["thaisdepaula", "atelie"].join("");
    assert.equal(sitemap.includes(typoDomain), false);
    assert.equal(robots.includes(typoDomain), false);
    assert.match(robots, /https:\/\/www\.thaisdepaulatelie\.com\.br\/sitemap\.xml/);
    assert.equal(sitemap.includes("<loc>https://www.thaisdepaulatelie.com.br/produto.html</loc>"), false);

    for (const p of PRODUCTS) {
      assert.ok(
        sitemap.includes(`https://www.thaisdepaulatelie.com.br/produto.html?p=${p.slug}`),
        `Sitemap deve conter ${p.slug}`
      );
    }

    assert.equal(businessDaysLabel(1), "1 dia útil");
    assert.equal(businessDaysLabel(2), "2 dias úteis");

    const productJs = fs.readFileSync(path.join(root, "js/product.js"), "utf8");
    assert.equal(productJs.includes('|| "caderno-floral-personalizado"'), false);
    assert.equal(productJs.includes("store.products()[0]"), false);
    assert.match(productJs, /renderBreadcrumb/);
    assert.match(productJs, /demoImageNotice/);

    const orderJs = fs.readFileSync(path.join(root, "js/order.js"), "utf8");
    assert.equal(orderJs.includes("store.orders()[0]"), false);
    assert.match(orderJs, /sanitizePublicOrder/);
    const bootSection = orderJs.slice(orderJs.indexOf("function bootOrderPage()"));
    assert.equal(bootSection.includes("store.orders("), false);

    const catalogJs = fs.readFileSync(path.join(root, "js/catalog.js"), "utf8");
    assert.match(catalogJs, /resetFilters/);
    assert.match(catalogJs, /state\.ordem = "destaques"/);

    const checkoutHtml = fs.readFileSync(path.join(root, "checkout.html"), "utf8");
    assert.match(checkoutHtml, /data-address-req aria-hidden="true" hidden/);

    const uiJs = fs.readFileSync(path.join(root, "js/ui.js"), "utf8");
    for (const slug of [
      "imas-personalizados-com-foto",
      "dupla-imas-flor-e-coracao",
      "calendario-de-mesa-personalizado",
      "calendario-de-mesa-floral-a6",
      "agenda-diaria-personalizada",
      "agenda-permanente-floral",
      "planner-anual-personalizado",
      "planner-semanal-de-mesa",
      "livro-do-bebe-e-maternidade",
      "caderneta-de-saude-do-bebe",
    ]) {
      assert.ok(uiJs.includes(`"${slug}"`), `ui.js deve sinalizar foto ilustrativa de ${slug}`);
    }

    const indexHtml = fs.readFileSync(path.join(root, "index.html"), "utf8");
    assert.equal(/8 linhas/i.test(indexHtml), false);

    const standardPages = [
      "index.html",
      "loja.html",
      "produto.html",
      "pedido.html",
      "conta.html",
      "minha-conta.html",
      "termos-de-uso.html",
      "termo-lgpd.html",
      "politica-de-privacidade.html",
      "404.html",
    ];
    for (const page of standardPages) {
      const html = fs.readFileSync(path.join(root, page), "utf8");
      assert.match(html, /class="demo-bar"/, `${page} deve conter demo-bar`);
      assert.match(html, /class="site-header"/, `${page} deve conter site-header`);
      assert.match(html, /<h2>Privacidade e Regras<\/h2>/, `${page} deve conter rodapé padronizado`);
      assert.match(html, /class="wa-float"/, `${page} deve conter wa-float`);
      assert.match(html, /js\/main\.js/, `${page} deve carregar main.js`);
    }
  });

  await t.test("QA-4. Ciclo completo de conta: cadastro, duplicado, senha fraca, edição, pedido logado, logout, login e exclusão LGPD", async () => {
    clearRateLimitsForTest();

    const makeCpf = (seed9) => {
      const d = seed9.split("").map(Number);
      let s1 = 0;
      for (let i = 0; i < 9; i += 1) s1 += d[i] * (10 - i);
      let d1 = (s1 * 10) % 11;
      if (d1 === 10) d1 = 0;
      d.push(d1);
      let s2 = 0;
      for (let i = 0; i < 10; i += 1) s2 += d[i] * (11 - i);
      let d2 = (s2 * 10) % 11;
      if (d2 === 10) d2 = 0;
      d.push(d2);
      return d.join("");
    };

    const ts = String(Date.now());
    const email1 = `qa.conta.${ts}@exemplo.com.br`;
    const email2 = `qa.conta2.${ts}@exemplo.com.br`;
    const password = `SenhaForte!${ts.slice(-4)}`;
    const cpf1 = makeCpf(String(Math.floor(100000000 + Math.random() * 899999999)));
    const cpf2 = makeCpf(String(Math.floor(100000000 + Math.random() * 899999999)));
    const phone1 = "43998887766";
    const orderId = `TP-2026-7${ts.slice(-3)}`;

    const createdUserIds = [];
    let createdOrderId = null;

    try {
      // 1. Senha fraca e campos obrigatórios vazios recusados com 422 e details
      const weakRes = await fetch(`${baseUrl}/api/v1/auth/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Ana",
          email: "invalido",
          phone: "123",
          cpf: "11111111111",
          password: "123",
          address: { cep: "860", street: "", number: "", district: "", city: "", uf: "XX" },
          acceptTerms: false,
          acceptLgpd: false,
        }),
      });
      assert.equal(weakRes.status, 422);
      const weakBody = await weakRes.json();
      assert.ok(weakBody.details.password);
      assert.ok(weakBody.details.email);
      assert.ok(weakBody.details.acceptTerms);
      assert.ok(weakBody.details.acceptLgpd);

      // 2. Cadastro válido retorna 201 com cookie HttpOnly e sem expor senha
      const baseAddress = {
        cep: "86010-150",
        street: "Av Higienópolis",
        number: "100",
        complement: "",
        district: "Centro",
        city: "Londrina",
        uf: "PR",
      };
      const regRes = await fetch(`${baseUrl}/api/v1/auth/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Marina Silva QA",
          email: email1,
          phone: phone1,
          cpf: cpf1,
          password,
          address: baseAddress,
          acceptTerms: true,
          acceptLgpd: true,
        }),
      });
      assert.equal(regRes.status, 201);
      const regCookie = (regRes.headers.get("set-cookie") || "").split(";")[0];
      assert.ok(regCookie.startsWith("tp_session="));
      const regBody = await regRes.json();
      createdUserIds.push(regBody.user.id);
      let csrf1 = regBody.csrfToken;
      assert.equal(JSON.stringify(regBody).includes(password), false);
      assert.equal(regBody.user.passwordHash, undefined);

      // 3. E-mail duplicado retorna 409 sem revelar dados da conta existente
      const dupRes = await fetch(`${baseUrl}/api/v1/auth/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Outra Pessoa QA",
          email: email1,
          phone: "43997776655",
          cpf: cpf2,
          password,
          address: baseAddress,
          acceptTerms: true,
          acceptLgpd: true,
        }),
      });
      assert.equal(dupRes.status, 409);
      const dupBody = await dupRes.json();
      assert.equal(JSON.stringify(dupBody).includes("Marina Silva QA"), false);

      // 4. Histórico inicial vazio
      const emptyOrdersRes = await fetch(`${baseUrl}/api/v1/me/orders`, { headers: { Cookie: regCookie } });
      assert.equal(emptyOrdersRes.status, 200);
      assert.deepEqual((await emptyOrdersRes.json()).orders, []);

      // 5. Edição de perfil inválida retorna 422 com details e não altera o banco
      const badEditRes = await fetch(`${baseUrl}/api/v1/me`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Cookie: regCookie, "X-CSRF-Token": csrf1 },
        body: JSON.stringify({
          name: "A",
          phone: "12",
          address: { ...baseAddress, cep: "000", city: "" },
        }),
      });
      assert.equal(badEditRes.status, 422);
      const badEditBody = await badEditRes.json();
      assert.ok(badEditBody.details.name);
      assert.ok(badEditBody.details.phone);
      assert.ok(badEditBody.details.cep);

      // 6. Edição de perfil válida persiste
      const okEditRes = await fetch(`${baseUrl}/api/v1/me`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Cookie: regCookie, "X-CSRF-Token": csrf1 },
        body: JSON.stringify({
          name: "Marina Silva Editada",
          phone: "43991112233",
          address: { ...baseAddress, number: "777", district: "Gleba Palhano" },
        }),
      });
      assert.equal(okEditRes.status, 200);
      const okEditBody = await okEditRes.json();
      assert.equal(okEditBody.user.name, "Marina Silva Editada");
      assert.equal(okEditBody.user.address.number, "777");

      // 7. Pedido logado aparece no histórico com itens e total, isolado de outro usuário
      const ordRes = await fetch(`${baseUrl}/api/v1/store/orders`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: regCookie },
        body: JSON.stringify({
          order: {
            id: orderId,
            customer: { name: "Marina Silva Editada", email: email1, phone: "(43) 99111-2233" },
            shipping: { method: "envio", ...baseAddress, number: "777", district: "Gleba Palhano" },
            payment: { method: "pix", status: "aprovado" },
            items: [{ productId: "p04", qty: 1, selections: {} }],
          },
          idempotencyKey: `ck_qa_conta_${ts}`,
        }),
      });
      assert.equal(ordRes.status, 201);
      createdOrderId = (await ordRes.json()).order.id;

      const myOrdRes = await fetch(`${baseUrl}/api/v1/me/orders`, { headers: { Cookie: regCookie } });
      assert.equal(myOrdRes.status, 200);
      const myOrdBody = await myOrdRes.json();
      assert.equal(myOrdBody.orders.length, 1);
      assert.equal(myOrdBody.orders[0].id, createdOrderId);
      assert.equal(myOrdBody.orders[0].items.length, 1);
      assert.equal(JSON.stringify(myOrdBody).includes("99111-2233"), false);
      assert.equal(JSON.stringify(myOrdBody).includes("Gleba Palhano"), false);

      // Segundo usuário não vê pedido do primeiro
      const reg2Res = await fetch(`${baseUrl}/api/v1/auth/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Outro Cliente QA",
          email: email2,
          phone: "43996665544",
          cpf: cpf2,
          password,
          address: baseAddress,
          acceptTerms: true,
          acceptLgpd: true,
        }),
      });
      assert.equal(reg2Res.status, 201);
      const reg2Cookie = (reg2Res.headers.get("set-cookie") || "").split(";")[0];
      createdUserIds.push((await reg2Res.json()).user.id);

      const otherOrdRes = await fetch(`${baseUrl}/api/v1/me/orders`, { headers: { Cookie: reg2Cookie } });
      assert.equal(otherOrdRes.status, 200);
      assert.deepEqual((await otherOrdRes.json()).orders, []);

      // 8. Logout invalida sessão
      const outRes = await fetch(`${baseUrl}/api/v1/auth/logout`, {
        method: "POST",
        headers: { Cookie: regCookie },
      });
      assert.equal(outRes.status, 200);
      assert.equal((await fetch(`${baseUrl}/api/v1/me`, { headers: { Cookie: regCookie } })).status, 401);

      // 9. Senha errada e e-mail inexistente retornam exatamente a mesma mensagem genérica
      const wrongPassRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email1, password: "SenhaErrada!123" }),
      });
      const unknownEmailRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: `nao.existe.${ts}@exemplo.com.br`, password: "SenhaErrada!123" }),
      });
      assert.equal(wrongPassRes.status, 401);
      assert.equal(unknownEmailRes.status, 401);
      assert.equal((await wrongPassRes.json()).message, (await unknownEmailRes.json()).message);

      // 10. Novo login com senha correta mantém os dados editados
      const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email1, password }),
      });
      assert.equal(loginRes.status, 200);
      const loginCookie = (loginRes.headers.get("set-cookie") || "").split(";")[0];
      const loginBody = await loginRes.json();
      csrf1 = loginBody.csrfToken;
      assert.equal(loginBody.user.name, "Marina Silva Editada");
      assert.equal(loginBody.user.address.number, "777");

      // 11. Exclusão LGPD: senha errada recusa (403); senha correta apaga/anonimiza conta e pedidos e bloqueia novo login
      const badDelRes = await fetch(`${baseUrl}/api/v1/me`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json", Cookie: loginCookie, "X-CSRF-Token": csrf1 },
        body: JSON.stringify({ password: "SenhaErrada!123" }),
      });
      assert.equal(badDelRes.status, 403);

      const okDelRes = await fetch(`${baseUrl}/api/v1/me`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json", Cookie: loginCookie, "X-CSRF-Token": csrf1 },
        body: JSON.stringify({ password }),
      });
      assert.equal(okDelRes.status, 200);

      assert.equal((await fetch(`${baseUrl}/api/v1/me`, { headers: { Cookie: loginCookie } })).status, 401);
      assert.equal(
        (
          await fetch(`${baseUrl}/api/v1/auth/login`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: email1, password }),
          })
        ).status,
        401
      );

      // Pedido histórico ficou anonimizado e inacessível via /track com o antigo e-mail
      const trAfterDel = await fetch(
        `${baseUrl}/api/v1/store/orders/${createdOrderId}/track?email=${encodeURIComponent(email1)}`
      );
      assert.equal(trAfterDel.status, 404);
      const { rows: ordRows } = await pool.query(
        "SELECT user_id, customer_json, shipping_json FROM public.orders WHERE id = $1",
        [createdOrderId]
      );
      assert.equal(ordRows[0]?.user_id, null);
      assert.equal(JSON.stringify(ordRows[0]).includes("Marina Silva"), false);
      assert.equal(JSON.stringify(ordRows[0]).includes("Higienópolis"), false);
    } finally {
      if (createdOrderId) {
        await pool.query("DELETE FROM public.orders WHERE id = $1", [createdOrderId]).catch(() => {});
      }
      if (createdUserIds.length) {
        await pool.query("DELETE FROM public.users WHERE id = ANY($1::uuid[])", [createdUserIds]).catch(() => {});
      }
      await pool.query("UPDATE public.products SET stock = 12 WHERE id = 'p04'").catch(() => {});
    }
  });

  await t.test("QA-9. Pool PostgreSQL ignora sslmode=require do Supabase sem SELF_SIGNED_CERT_IN_CHAIN, logs sanitizados e registro atômico", async () => {
    const cfg1 = buildPoolConfig("postgresql://user:pass@aws-1-us-west-2.pooler.supabase.com:6543/postgres?sslmode=require&supa=base-pooler.x", {
      isServerless: true,
      caCert: "",
    });
    assert.deepEqual(cfg1.ssl, { rejectUnauthorized: false });
    assert.equal(cfg1.connectionString.includes("sslmode="), false);
    assert.equal(cfg1.connectionString.includes("supa=base-pooler.x"), true);

    const cfgQuoted = buildPoolConfig('  "postgresql://user:[s3nh@!]@host.supabase.co:5432/postgres?sslmode=require"  ', {
      isServerless: false,
      caCert: "",
    });
    assert.equal(cfgQuoted.connectionString.includes("%40"), true);
    assert.equal(cfgQuoted.connectionString.includes("sslmode="), false);
    assert.deepEqual(cfgQuoted.ssl, { rejectUnauthorized: false });

    const cfgLocal = buildPoolConfig("postgresql://postgres:postgres@localhost:5432/postgres", { caCert: "" });
    assert.equal(cfgLocal.ssl, false);

    const cfgCa = buildPoolConfig("postgresql://user:pass@db.supabase.co:5432/postgres?sslmode=require", {
      caCert: "-----BEGIN CERTIFICATE-----\\nTESTCERT\\n-----END CERTIFICATE-----",
    });
    assert.equal(cfgCa.ssl.rejectUnauthorized, true);
    assert.equal(cfgCa.ssl.ca.includes("\nTESTCERT\n"), true);

    if (process.env.DATABASE_URL) {
      const baseDbUrl = process.env.DATABASE_URL.trim();
      const vercelStyleUrl = `${baseDbUrl}${baseDbUrl.includes("?") ? "&" : "?"}sslmode=require&supa=base-pooler.x`;
      const tlsPool = new pg.Pool(buildPoolConfig(vercelStyleUrl, { isServerless: true, caCert: "" }));
      try {
        const { rows } = await tlsPool.query("SELECT 1 AS ok");
        assert.equal(rows[0]?.ok, 1);
      } finally {
        await tlsPool.end();
      }
    }

    const tlsClass = classifyServerError({ code: "SELF_SIGNED_CERT_IN_CHAIN" });
    assert.equal(tlsClass.internalCode, "DB_TLS_ERROR");
    assert.equal(tlsClass.publicCode, "INTERNAL_ERROR");
    assert.equal(tlsClass.isConfigUnavailable, false);

    const cfgClass = classifyServerError({ code: "DATABASE_NOT_CONFIGURED" });
    assert.equal(cfgClass.internalCode, "DB_NOT_CONFIGURED");
    assert.equal(cfgClass.publicCode, "DATABASE_NOT_CONFIGURED");
    assert.equal(cfgClass.isConfigUnavailable, true);

    const sanitized = sanitizeErrorSummary(
      "Falha em postgresql://postgres:SenhaSecreta123@db.host:5432/postgres para cliente@exemplo.com CPF 123.456.789-01"
    );
    assert.equal(sanitized.includes("SenhaSecreta123"), false);
    assert.equal(sanitized.includes("cliente@exemplo.com"), false);
    assert.equal(sanitized.includes("123.456.789-01"), false);

    clearRateLimitsForTest();
    const ts = Date.now();
    const raceEmail = `qa.race.${ts}@exemplo.com.br`;
    const raceNine = String(ts).slice(-9).padStart(9, "7");
    const makeCpf = (seed) => {
      const d = seed.split("").map(Number);
      let s1 = 0;
      for (let i = 0; i < 9; i += 1) s1 += d[i] * (10 - i);
      let d1 = (s1 * 10) % 11;
      if (d1 === 10) d1 = 0;
      d.push(d1);
      let s2 = 0;
      for (let i = 0; i < 10; i += 1) s2 += d[i] * (11 - i);
      let d2 = (s2 * 10) % 11;
      if (d2 === 10) d2 = 0;
      d.push(d2);
      return d.join("");
    };
    const racePayload = {
      name: "Teste Concorrencia Cadastro",
      email: raceEmail,
      phone: "43998887766",
      cpf: makeCpf(raceNine),
      password: "Forte@2026!QaRace",
      address: {
        cep: "86010-150",
        street: "Rua Teste Race",
        number: "10",
        complement: "",
        district: "Centro",
        city: "Londrina",
        uf: "PR",
      },
      acceptTerms: true,
      acceptLgpd: true,
    };

    try {
      const [rA, rB] = await Promise.all([
        fetch(`${baseUrl}/api/v1/auth/register`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(racePayload),
        }),
        fetch(`${baseUrl}/api/v1/auth/register`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(racePayload),
        }),
      ]);
      const statuses = [rA.status, rB.status].sort((a, b) => a - b);
      assert.deepEqual(statuses, [201, 409]);

      const { rows: countRows } = await pool.query(
        "SELECT id FROM public.users WHERE email = $1",
        [raceEmail]
      );
      assert.equal(countRows.length, 1);
    } finally {
      await pool.query("DELETE FROM public.users WHERE email = $1", [raceEmail]).catch(() => {});
    }
  });
});
