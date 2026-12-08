(()=> {
 const c=window.APP_CONFIG,db=window.supabase.createClient(c.SUPABASE_URL,c.SUPABASE_ANON_KEY),$=id=>document.getElementById(id);
 let ready=false;
 const message=(t,ok=false)=>{const el=$("activationMessage");el.textContent=t;el.classList.toggle("success",ok)};
 async function checkSession(){
  const {data:{session},error}=await db.auth.getSession();
  if(error)throw error;
  if(!session){$("activationIntro").textContent="O link pode ter expirado ou já ter sido utilizado. Peça ao administrador um novo convite.";message("Não foi possível validar o convite. Solicite um novo link ao administrador.");return}
  const {data:profile,error:profileError}=await db.from("profiles").select("full_name,role").eq("id",session.user.id).maybeSingle();
  if(profileError)throw profileError;
  if(profile?.role!=="employee"){message("Este convite não corresponde a uma conta de funcionário. Entre em contato com o administrador.");return}
  $("activationIntro").textContent="Olá, "+(profile.full_name||"")+". Crie sua senha para acessar o painel da equipe.";
  $("activationForm").hidden=false;$("backLink").hidden=true;message("Convite validado. Escolha uma senha segura.");ready=true;
 }
 $("activationForm").addEventListener("submit",async e=>{
  e.preventDefault();if(!ready)return;
  const password=$("newPassword").value,confirm=$("confirmPassword").value,button=$("activateButton");
  if(password.length<8){message("A senha precisa ter pelo menos 8 caracteres.");return}
  if(password!==confirm){message("As senhas não coincidem.");return}
  button.disabled=true;button.textContent="Ativando...";
  const {error}=await db.auth.updateUser({password});
  if(error){message("Não foi possível definir a senha: "+error.message);button.disabled=false;button.textContent="Ativar acesso e abrir painel";return}
  message("Acesso ativado! Abrindo o painel da equipe...",true);
  window.location.replace("painel.html");
 });
 db.auth.onAuthStateChange((event)=>{if(event==="SIGNED_IN"||event==="INITIAL_SESSION"){checkSession().catch(err=>{console.error(err);message("Erro ao validar convite. Tente abrir o link novamente.")})}});
 checkSession().catch(err=>{console.error(err);message("Erro ao validar convite: "+err.message)});
})();