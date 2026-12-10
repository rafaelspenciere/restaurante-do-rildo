import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const allowedOrigins = new Set(["https://restaurantedorildo.com.br","https://www.restaurantedorildo.com.br","https://rafaelspenciere.github.io", (()=>{try{return new URL(Deno.env.get("SITE_URL")??"https://restaurantedorildo.com.br").origin}catch{return "https://restaurantedorildo.com.br"}})()]);
const corsFor = (req: Request) => ({ "Access-Control-Allow-Origin": allowedOrigins.has(req.headers.get("Origin") ?? "") ? (req.headers.get("Origin") ?? "") : "https://restaurantedorildo.com.br", "Vary":"Origin", "Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods":"POST, OPTIONS", "Content-Type":"application/json" });
const reply=(req:Request,body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:corsFor(req)});

Deno.serve(async req=>{
  if(req.method==="OPTIONS")return new Response("ok",{headers:corsFor(req)});
  if(req.method!=="POST")return reply(req,{error:"Método não permitido."},405);
  const url=Deno.env.get("SUPABASE_URL")!,anon=Deno.env.get("SUPABASE_ANON_KEY")!,service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,mpToken=Deno.env.get("MERCADOPAGO_ACCESS_TOKEN");
  if(!mpToken)return reply(req,{error:"O pagamento ainda não foi configurado pela loja."},503);
  const auth=req.headers.get("Authorization")??"";
  if(!auth.startsWith("Bearer "))return reply(req,{error:"Faça login para continuar."},401);
  const userClient=createClient(url,anon,{global:{headers:{Authorization:auth}}});
  const {data:{user},error:userError}=await userClient.auth.getUser();
  if(userError||!user?.email)return reply(req,{error:"Sessão inválida. Entre novamente."},401);
  const admin=createClient(url,service);let orderId:string|null=null;
  try{
    const body=await req.json(),items=Array.isArray(body.items)?body.items:[],type=body.order_type,method=body.payment_method,deliveryPoint=body.delivery_point;
    const {data:storeSetting,error:storeError}=await admin.from("store_settings").select("setting_value").eq("setting_key","store_open").maybeSingle();
    if(storeError){console.error("Store status lookup failed:",storeError);return reply(req,{error:"Não foi possível confirmar se a loja está aberta. Tente novamente."},503);}const {data:deliverySetting,error:deliveryError}=await admin.from("store_settings").select("setting_value").eq("setting_key","delivery_enabled").maybeSingle();if(deliveryError)return reply(req,{error:"Não foi possível confirmar a disponibilidade do delivery. Tente novamente."},503);const deliveryEnabled=deliverySetting?.setting_value?.enabled===true;
    if(storeSetting?.setting_value?.open!==true)return reply(req,{error:"A loja está fechada ou indisponível no momento e não está aceitando pedidos. Volte quando estivermos abertos."},403);
    if(!items.length||items.length>30)return reply(req,{error:"Carrinho vazio ou com itens demais."},400);
    if(!["delivery","pickup","hapvida"].includes(type)||!["pix","card"].includes(method))return reply(req,{error:"Dados do pedido inválidos."},400);if(type==="delivery"&&!deliveryEnabled)return reply(req,{error:"O delivery está temporariamente desativado. Escolha retirada na loja ou Hapvida."},403);if(type==="hapvida"&&!["entrada_1","entrada_2"].includes(deliveryPoint))return reply(req,{error:"Escolha uma entrada válida da Hapvida."},400);
    if(type==="delivery"&&(typeof body.delivery_address!=="string"||body.delivery_address.trim().length<8))return reply(req,{error:"Informe um endereço completo para entrega."},400);
    const qty=new Map<string,number>();
    for(const item of items){if(typeof item.product_id!=="string"||!Number.isInteger(item.quantity)||item.quantity<1||item.quantity>20)return reply(req,{error:"Um item do carrinho é inválido."},400);qty.set(item.product_id,(qty.get(item.product_id)??0)+item.quantity)}
    const ids=[...qty.keys()],{data:products,error:productError}=await admin.from("products").select("id,name,price,available").in("id",ids).eq("available",true);
    if(productError)throw productError;if(!products||products.length!==ids.length)return reply(req,{error:"Um ou mais produtos não estão disponíveis."},409);
    const map=new Map(products.map(p=>[p.id,p]));
    const rows=ids.map(id=>{const p=map.get(id)!,quantity=qty.get(id)!,unit=Number(p.price);return{product_id:id,product_name:p.name,quantity,unit_price:unit,subtotal:Number((unit*quantity).toFixed(2))}});
    const total=Number(rows.reduce((s,x)=>s+x.subtotal,0).toFixed(2));if(total<=0)return reply(req,{error:"Valor do pedido inválido."},400);
    const {data:profile}=await admin.from("profiles").select("full_name").eq("id",user.id).maybeSingle();
    const {data:order,error:orderError}=await admin.from("orders").insert({customer_id:user.id,order_type:type,delivery_address:type==="delivery"?body.delivery_address.trim():null,delivery_point:type==="hapvida"?deliveryPoint:null,notes:typeof body.notes==="string"?body.notes.slice(0,500):null,total,status:"pending"}).select("id,order_number,total").single();
    if(orderError)throw orderError;orderId=order.id;
    const {error:itemError}=await admin.from("order_items").insert(rows.map(x=>({...x,order_id:order.id})));if(itemError)throw itemError;
    const site=(Deno.env.get("SITE_URL")??req.headers.get("origin")??"").replace(/\/$/,"");
    if(!site.startsWith("https://"))throw new Error("Configure SITE_URL com o endereço HTTPS do site.");
    const excluded=method==="pix"?[{id:"credit_card"},{id:"debit_card"}]:[{id:"bank_transfer"}];
    const pref={items:rows.map(x=>({id:x.product_id,title:x.product_name,quantity:x.quantity,currency_id:"BRL",unit_price:x.unit_price})),payer:{email:user.email,name:profile?.full_name??undefined},external_reference:order.id,notification_url:url+"/functions/v1/mercadopago-webhook",back_urls:{success:site+"/pedido-retorno.html?status=success",pending:site+"/pedido-retorno.html?status=pending",failure:site+"/pedido-retorno.html?status=failure"},auto_return:"approved",payment_methods:{excluded_payment_types:excluded},statement_descriptor:"RILDO LANCHONETE"};
    const mp=await fetch("https://api.mercadopago.com/checkout/preferences",{method:"POST",headers:{Authorization:"Bearer "+mpToken,"Content-Type":"application/json"},body:JSON.stringify(pref)}),preference=await mp.json();
    if(!mp.ok||!preference.init_point)throw new Error(preference.message??"Mercado Pago não conseguiu gerar o pagamento.");
    const {error:payError}=await admin.from("payments").insert({order_id:order.id,method,status:"pending",amount:total,provider_preference_id:String(preference.id),checkout_url:preference.init_point});
    if(payError)throw payError;
    await admin.from("notifications").insert({user_id:user.id,order_id:order.id,title:"Pedido recebido",message:"Seu pedido #"+order.order_number+" foi criado. Aguardando confirmação do pagamento."});
    const resendKey=Deno.env.get("RESEND_API_KEY");
    if(resendKey){
      try{
        const emailResponse=await fetch("https://api.resend.com/emails",{
          method:"POST",
          headers:{"Authorization":"Bearer "+resendKey,"Content-Type":"application/json"},
          body:JSON.stringify({
            from:"Restaurante do Rildo <pedidos@auth.restaurantedorildo.com.br>",
            to:[user.email],
            template:{
              id:"75caf682-93ff-4820-b6aa-c6b51a5c4b43",
              variables:{
                CUSTOMER_NAME:profile?.full_name??"cliente",
                ORDER_NUMBER:String(order.order_number),
                ORDER_TOTAL:total.toFixed(2).replace(".",","),
                PAYMENT_METHOD:method==="pix"?"PIX":"Cartão"
              }
            }
          })
        });
        if(!emailResponse.ok)console.error("Resend pedido:",await emailResponse.text());
      }catch(emailError){console.error("Falha ao enviar email do pedido:",emailError)}
    }else{console.warn("RESEND_API_KEY não configurada; email do pedido não enviado.")}
    return reply(req,{order_id:order.id,order_number:order.order_number,checkout_url:preference.init_point});
  }catch(error){if(orderId)await admin.from("orders").delete().eq("id",orderId);console.error(error);return reply(req,{error:error instanceof Error?error.message:"Não foi possível criar o pedido."},400)}
});