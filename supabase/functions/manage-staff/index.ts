import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
const allowedOrigin=(()=>{try{return new URL(Deno.env.get("SITE_URL")??"https://rafaelspenciere.github.io").origin}catch{return "https://rafaelspenciere.github.io"}})();
const cors={"Access-Control-Allow-Origin":allowedOrigin,"Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS","Content-Type":"application/json"};
const reply=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:cors});
Deno.serve(async req=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers:cors});
 if(req.method!=="POST")return reply({error:"Método não permitido"},405);
 const url=Deno.env.get("SUPABASE_URL")!,anon=Deno.env.get("SUPABASE_ANON_KEY")!,service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,auth=req.headers.get("Authorization")??"";
 if(!auth.startsWith("Bearer "))return reply({error:"Não autorizado"},401);
 const caller=createClient(url,anon,{global:{headers:{Authorization:auth}}}),{data:{user}}=await caller.auth.getUser();
 if(!user)return reply({error:"Sessão inválida"},401);
 const admin=createClient(url,service),{data:profile}=await admin.from("profiles").select("role").eq("id",user.id).maybeSingle();
 if(profile?.role!=="admin")return reply({error:"Somente o proprietário pode gerenciar funcionários."},403);
 try{
  const body=await req.json();
  if(body.action==="invite"){
   const email=String(body.email??"").trim().toLowerCase(),name=String(body.name??"").trim();
   if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||name.length<2)return reply({error:"Informe nome e e-mail válidos."},400);
   const resendKey=Deno.env.get("RESEND_API_KEY");
   if(!resendKey)return reply({error:"O envio de convites ainda não está configurado. Configure RESEND_API_KEY no Supabase."},503);
   const {data:usersData,error:listError}=await admin.auth.admin.listUsers({page:1,perPage:1000});
   if(listError)throw listError;
   const existingUser=usersData.users.find(item=>item.email?.toLowerCase()===email);
   const linkType=existingUser?"magiclink":"invite";
   const {data,error}=await admin.auth.admin.generateLink({type:linkType,email,options:{data:{full_name:name},redirectTo:(Deno.env.get("SITE_URL")??"https://restaurantedorildo.com.br")+"/ativar-funcionario.html"}});
   if(error)throw error;
   const inviteUrl=data?.properties?.action_link;
   if(!data?.user?.id||!inviteUrl)throw new Error("O Supabase não conseguiu gerar o link de convite.");
   const {error:profileError}=await admin.from("profiles").upsert({id:data.user.id,full_name:name,role:"employee"},{onConflict:"id"});
   if(profileError)throw profileError;
   const emailResponse=await fetch("https://api.resend.com/emails",{
    method:"POST",
    headers:{"Authorization":"Bearer "+resendKey,"Content-Type":"application/json"},
    body:JSON.stringify({
     from:"Restaurante do Rildo <pedidos@auth.restaurantedorildo.com.br>",
     to:[email],
     template:{id:"676a055a-d3c9-46a8-abca-f01ede6512c8",variables:{EMPLOYEE_NAME:name,INVITE_URL:inviteUrl}}
    })
   });
   if(!emailResponse.ok){
    const details=await emailResponse.text();
    await admin.from("profiles").delete().eq("id",data.user.id);
    await admin.auth.admin.deleteUser(data.user.id);
    console.error("Resend convite:",details);
    return reply({error:"Não foi possível enviar o convite por email. Confira a configuração do Resend e tente novamente."},502);
   }
   return reply({message:"Convite enviado para "+email+"."});
  }
  if(body.action==="revoke"){
   const target=String(body.user_id??"");if(!target||target===user.id)return reply({error:"Não é possível remover seu próprio acesso."},400);
   const {data:targetProfile}=await admin.from("profiles").select("role").eq("id",target).maybeSingle();
   if(targetProfile?.role!=="employee")return reply({error:"Somente contas de funcionário podem ser removidas."},400);
   const {error}=await admin.from("profiles").update({role:"customer"}).eq("id",target);if(error)throw error;
   return reply({message:"Acesso do funcionário removido."});
  }
  return reply({error:"Ação inválida."},400);
 }catch(error){console.error(error);return reply({error:error instanceof Error?error.message:"Não foi possível gerenciar a equipe."},400)}
});