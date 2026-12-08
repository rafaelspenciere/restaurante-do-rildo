import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

async function validSignature(secret: string, signature: string, requestId: string, dataId: string) {
  const parts = Object.fromEntries(signature.split(",").map((part) => {
    const [key, ...value] = part.trim().split("=");
    return [key, value.join("=")];
  }));
  const ts = parts.ts;
  const v1 = parts.v1;
  if (!ts || !v1 || !/^[a-f0-9]{64}$/i.test(v1)) return false;
  const manifest = `id:${dataId.toLowerCase()};request-id:${requestId};ts:${ts};`;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(manifest)));
  const expected = [...digest].map((b) => b.toString(16).padStart(2, "0")).join("");
  if (expected.length !== v1.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ v1.toLowerCase().charCodeAt(i);
  return diff === 0;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return reply({ error: "Método não permitido." }, 405);

  const token = Deno.env.get("MERCADOPAGO_ACCESS_TOKEN");
  const secret = Deno.env.get("MERCADOPAGO_WEBHOOK_SECRET");
  const url = Deno.env.get("SUPABASE_URL");
  const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!token || !url || !service) return reply({ error: "Webhook não configurado corretamente." }, 503);

  try {
    const requestUrl = new URL(req.url);
    let body: any = {};
    try { body = await req.json(); } catch { body = {}; }

    const queryId = requestUrl.searchParams.get("data.id") ?? requestUrl.searchParams.get("id") ?? "";
    const bodyId = body?.data?.id ?? body?.id ?? "";
    const resourceId = typeof body?.resource === "string" ? (body.resource.match(/\/(\d+)(?:\?.*)?$/)?.[1] ?? "") : "";
    const dataId = String(queryId || bodyId || resourceId);
    const topic = String(requestUrl.searchParams.get("type") ?? requestUrl.searchParams.get("topic") ?? body?.type ?? body?.topic ?? body?.action ?? "").toLowerCase();

    if (topic.includes("merchant_order")) return reply({ received: true, ignored: true });
    if (!/^\d+$/.test(dataId)) return reply({ error: "Identificador de pagamento ausente ou inválido." }, 400);

    const isLegacyPayment = topic === "payment" ||
      requestUrl.searchParams.get("topic") === "payment" ||
      requestUrl.searchParams.get("type") === "payment";

    if (!isLegacyPayment) {
      const signature = req.headers.get("x-signature") ?? "";
      const requestId = req.headers.get("x-request-id") ?? "";
      if (!secret || !signature || !requestId || !await validSignature(secret, signature, requestId, dataId)) {
        return reply({ error: "Assinatura inválida ou incompleta para notificação não-legada." }, 401);
      }
    }

    const response = await fetch("https://api.mercadopago.com/v1/payments/" + encodeURIComponent(dataId), {
      headers: { Authorization: "Bearer " + token }
    });
    if (!response.ok) {
      console.error("Mercado Pago API lookup failed:", response.status);
      return reply({ error: "Não foi possível validar o pagamento na API do Mercado Pago." }, 502);
    }
    const payment = await response.json();
    if (String(payment.id) !== dataId || !payment.external_reference || !payment.status) {
      return reply({ received: true, ignored: true });
    }

    const admin = createClient(url, service);
    const { data: order, error: orderError } = await admin.from("orders")
      .select("id,customer_id,total,order_number,status").eq("id", String(payment.external_reference)).maybeSingle();
    if (orderError) throw orderError;
    if (!order) return reply({ error: "Pedido não encontrado para este pagamento." }, 404);
    if (Math.abs(Number(payment.transaction_amount) - Number(order.total)) > 0.01) {
      return reply({ error: "Valor do pagamento diferente do total do pedido." }, 409);
    }

    const statusMap: Record<string, string> = {
      approved: "approved", rejected: "rejected", cancelled: "rejected",
      refunded: "refunded", charged_back: "refunded",
      pending: "pending", in_process: "pending", authorized: "pending"
    };
    const nextStatus = statusMap[payment.status] ?? "pending";
    const { data: current, error: currentError } = await admin.from("payments")
      .select("id,status").eq("order_id", order.id).maybeSingle();
    if (currentError) throw currentError;
    if (!current) return reply({ error: "Registro de pagamento do pedido não encontrado." }, 404);

    const finalStatus = current.status === "approved" && nextStatus === "pending" ? "approved" : nextStatus;
    const { error: updateError } = await admin.from("payments").update({
      status: finalStatus,
      provider_payment_id: String(payment.id),
      payment_method_detail: payment.payment_method_id ?? null
    }).eq("id", current.id);
    if (updateError) throw updateError;

    // When payment is approved, move a still-pending order to accepted.
    // Do not overwrite an order already being prepared, ready, completed, or cancelled.
    let orderStatus = order.status;
    if (finalStatus === "approved" && order.status === "pending") {
      const { error: orderUpdateError } = await admin.from("orders")
        .update({ status: "accepted" }).eq("id", order.id).eq("status", "pending");
      if (orderUpdateError) throw orderUpdateError;
      orderStatus = "accepted";
    }

    if (order.customer_id && current.status !== finalStatus) {
      const { error: notificationError } = await admin.from("notifications").insert({
        user_id: order.customer_id, order_id: order.id,
        title: finalStatus === "approved" ? "Pagamento aprovado!" : "Atualização do pagamento",
        message: finalStatus === "approved"
          ? "Pagamento do pedido #" + order.order_number + " confirmado. Seu pedido foi aceito pela loja."
          : "Pagamento do pedido #" + order.order_number + ": " + payment.status + "."
      });
      if (notificationError) console.error("Notification insert failed:", notificationError);
    }
    return reply({ received: true, payment_status: finalStatus, order_status: orderStatus });
  } catch (error) {
    console.error("Webhook processing error:", error);
    return reply({ error: "Falha ao processar notificação." }, 500);
  }
});