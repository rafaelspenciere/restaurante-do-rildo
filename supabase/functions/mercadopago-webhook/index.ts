import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
const reply=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"Content-Type":"application/json"}});
Deno.serve(async req=>{
  if(req.method!=="POST"&&req.method!=="GET")return reply({error:"Método não permitido"},405);
  const token=Deno.env.get("MERCADOPAGO_ACCESS_TOKEN");if(!token)return reply({error:"Pagamento não configurado"},503);
  try{
    const u=new URL(req.url);let id=u.searchParams.get("data.id")??u.searchParams.get("id");
    if(!id&&req.method==="POST"){const b=await req.json();id=b?.data?.id?String(b.data.id):null}
    if(!id||!/^\d+$/.test(id))return reply({received:true,ignored:true});
    // Nunca confiamos no corpo do webhook como prova: consultamos o pagamento na API oficial.
    const response=await fetch("https://api.mercadopago.com/v1/payments/"+id,{headers:{Authorization:"Bearer "+token}});
    if(!response.ok)return reply({error:"Não foi possível validar o pagamento."},502);
    const payment=await response.json();if(!payment.external_reference||!payment.status)return reply({received:true,ignored:true});
    const admin=createClient(Deno.env.get("SUPABASE_URL")!,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const {data:order}=await admin.from("orders").select("id,customer_id,total,order_number").eq("id",String(payment.external_reference)).maybeSingle();
    if(!order)return reply({error:"Pedido não encontrado."},404);
    if(Math.abs(Number(payment.transaction_amount)-Number(order.total))>0.01)return reply({error:"Valor divergente."},409);
    const map:Record<string,string>={approved:"approved",rejected:"rejected",cancelled:"rejected",refunded:"refunded",charged_back:"refunded",pending:"pending",in_process:"pending",authorized:"pending"};
    const status=map[payment.status]??"pending";
    const {error}=await admin.from("payments").update({status,provider_payment_id:String(payment.id),payment_method_detail:payment.payment_method_id??null}).eq("order_id",order.id);
    if(error)throw error;
    if(order.customer_id)await admin.from("notifications").insert({user_id:order.customer_id,order_id:order.id,title:status==="approved"?"Pagamento aprovado!":"Atualização do pagamento",message:status==="approved"?"Pagamento do pedido #"+order.order_number+" confirmado. A loja já pode receber seu pedido.":"Pagamento do pedido #"+order.order_number+": "+payment.status+"."});
    return reply({received:true,payment_status:status});
  }catch(error){console.error(error);return reply({error:"Falha ao processar notificação."},500)}
});