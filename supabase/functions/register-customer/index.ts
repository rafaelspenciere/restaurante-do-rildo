import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const siteUrl = (Deno.env.get("SITE_URL") ?? "https://restaurantedorildo.com.br").replace(/\/$/, "");
const cors = {
  "Access-Control-Allow-Origin": siteUrl,
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json"
};
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: cors });
const attempts = new Map<string, { count: number; start: number }>();

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply({ error: "Método não permitido." }, 405);

  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
  const now = Date.now();
  const current = attempts.get(ip);
  if (current && now - current.start < 10 * 60 * 1000 && current.count >= 5) {
    return reply({ error: "Muitas tentativas. Aguarde alguns minutos e tente novamente." }, 429);
  }
  if (!current || now - current.start >= 10 * 60 * 1000) attempts.set(ip, { count: 1, start: now });
  else attempts.set(ip, { ...current, count: current.count + 1 });

  try {
    const body = await req.json();
    const email = String(body.email ?? "").trim().toLowerCase();
    const password = String(body.password ?? "");
    const name = String(body.name ?? "").trim();
    const phone = String(body.phone ?? "").trim();

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return reply({ error: "Informe um e-mail válido." }, 400);
    if (password.length < 8) return reply({ error: "A senha precisa ter pelo menos 8 caracteres." }, 400);
    if (name.length < 2 || name.length > 120) return reply({ error: "Informe seu nome completo." }, 400);
    if (phone.length > 30) return reply({ error: "Confira o telefone informado." }, 400);

    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const resendKey = Deno.env.get("RESEND_API_KEY");
    if (!serviceKey || !resendKey) return reply({ error: "O cadastro por e-mail ainda não está configurado. Tente novamente mais tarde." }, 503);

    const admin = createClient(Deno.env.get("SUPABASE_URL")!, serviceKey);
    const { data, error } = await admin.auth.admin.generateLink({
      type: "signup",
      email,
      password,
      options: {
        data: { full_name: name, phone },
        redirectTo: siteUrl + "/index.html?confirmed=1"
      }
    });
    if (error) {
      const message = error.message.toLowerCase().includes("already") || error.message.toLowerCase().includes("registered")
        ? "Este e-mail já possui cadastro. Entre na sua conta ou use a opção de recuperar senha."
        : "Não foi possível iniciar o cadastro. Confira os dados e tente novamente.";
      return reply({ error: message }, 400);
    }

    const userId = data.user?.id;
    const confirmUrl = data.properties?.action_link;
    if (!userId || !confirmUrl) throw new Error("Não foi possível gerar o link de confirmação.");

    const { error: profileError } = await admin.from("profiles").upsert({
      id: userId,
      full_name: name,
      phone,
      role: "customer"
    }, { onConflict: "id" });
    if (profileError) {
      await admin.auth.admin.deleteUser(userId);
      throw profileError;
    }

    const emailResponse = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { "Authorization": "Bearer " + resendKey, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: "Restaurante do Rildo <pedidos@auth.restaurantedorildo.com.br>",
        to: [email],
        template: {
          id: "f6bf69ad-fa79-4bd6-8a9a-f0572b6868da",
          variables: { CUSTOMER_NAME: name, CONFIRM_URL: confirmUrl }
        }
      })
    });

    if (!emailResponse.ok) {
      const details = await emailResponse.text();
      await admin.from("profiles").delete().eq("id", userId);
      await admin.auth.admin.deleteUser(userId);
      console.error("Falha no envio de confirmação:", details);
      return reply({ error: "Não foi possível enviar o e-mail de confirmação. Tente novamente em alguns minutos." }, 502);
    }

    return reply({ message: "Cadastro criado. Confira seu e-mail para confirmar a conta." }, 200);
  } catch (error) {
    console.error("register-customer:", error);
    return reply({ error: "Ocorreu um erro ao criar sua conta. Tente novamente." }, 500);
  }
});