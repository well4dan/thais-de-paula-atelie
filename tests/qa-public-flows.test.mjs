// Testes dos fluxos públicos corrigidos no QA (P0-P8):
// Cupom BEMVINDA10 / inválido / mínimo, criação de pedido com recálculo + idempotência,
// acompanhamento por código + e-mail, produto inválido, SEO/sitemap e consistência de páginas.

import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const { handleApiRequest, clearRateLimitsForTest } = await import("../server/auth-routes.mjs");
const { pool, ensureDatabaseReady } = await import("../server/pg-pool.mjs");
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
});
