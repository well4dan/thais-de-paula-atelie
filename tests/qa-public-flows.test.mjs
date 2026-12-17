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

  await t.test("QA-2. Criação de pedido com idempotência (X-Idempotency-Key), frete grátis >= R$ 199 e rastreio código + e-mail", async () => {
    clearRateLimitsForTest();
    const suffix = String(Date.now()).slice(-5);
    const email = `qa.pedido.${suffix}@exemplo.com.br`;
    const phone = `(43) 99${suffix.slice(0, 3)}-${suffix.slice(1, 5)}`;
    const idemKey = `ck_qa_idem_${Date.now()}`;
    const orderId = `TP-2026-9${suffix.slice(-3)}`;
    let createdOrderId = orderId;

    // Produto pronta entrega p02 (R$ 54,90 x 4 = R$ 219,60 >= R$ 199 -> frete grátis no envio)
    const { rows: beforeStockRows } = await pool.query("SELECT stock FROM public.products WHERE id = 'p02'");
    const initialStock = Number(beforeStockRows[0]?.stock ?? 8);
    if (initialStock < 5) {
      await pool.query("UPDATE public.products SET stock = 8 WHERE id = 'p02'");
    }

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
      assert.equal(b1.order.totals.shipping, 0);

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

      // Acompanhamento: e-mail correto retorna 200 sem PII desnecessário e com imagem válida
      const trOk = await fetch(`${baseUrl}/api/v1/store/orders/${createdOrderId}/track?email=${encodeURIComponent(email)}`);
      assert.equal(trOk.status, 200);
      const trOkBody = await trOk.json();
      assert.equal(trOkBody.order.id, createdOrderId);
      assert.ok(trOkBody.order.items[0].image.startsWith("/img/"));
      assert.equal(JSON.stringify(trOkBody).includes(phone), false);

      // Acompanhamento: e-mail errado vs código inexistente retornam exatamente mesmo 404 genérico
      const trWrongEmail = await fetch(`${baseUrl}/api/v1/store/orders/${createdOrderId}/track?email=errado@exemplo.com.br`);
      const trMissingCode = await fetch(`${baseUrl}/api/v1/store/orders/TP-9999-9999/track?email=${encodeURIComponent(email)}`);
      assert.equal(trWrongEmail.status, 404);
      assert.equal(trMissingCode.status, 404);
      const msgWrong = (await trWrongEmail.json()).message;
      const msgMissing = (await trMissingCode.json()).message;
      assert.equal(msgWrong, msgMissing);
    } finally {
      await pool.query("DELETE FROM public.coupon_redemptions WHERE order_id = $1", [createdOrderId]);
      await pool.query("DELETE FROM public.orders WHERE id = $1", [createdOrderId]);
      await pool.query("UPDATE public.products SET stock = $1 WHERE id = 'p02'", [Math.max(8, initialStock)]);
      await pool.query(
        "UPDATE public.coupons c SET used_count = (SELECT COUNT(*)::int FROM public.coupon_redemptions cr WHERE cr.coupon_code = c.code)"
      );
    }
  });

  await t.test("QA-3. SEO, Sitemap, Produto Inválido, Pedido sem Exemplo e Consistência das Páginas", () => {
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

    const productJs = fs.readFileSync(path.join(root, "js/product.js"), "utf8");
    assert.equal(productJs.includes('|| "caderno-floral-personalizado"'), false);
    assert.equal(productJs.includes("store.products()[0]"), false);

    const orderJs = fs.readFileSync(path.join(root, "js/order.js"), "utf8");
    assert.equal(orderJs.includes("store.orders()[0]"), false);

    const indexHtml = fs.readFileSync(path.join(root, "index.html"), "utf8");
    assert.equal(/8 linhas/i.test(indexHtml), false);

    const notFoundHtml = fs.readFileSync(path.join(root, "404.html"), "utf8");
    assert.match(notFoundHtml, /site-header/);
    assert.match(notFoundHtml, /site-footer/);
    assert.match(notFoundHtml, /wa-float/);
    assert.match(notFoundHtml, /js\/main\.js/);
  });
});
