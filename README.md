# Restaurante do Rildo — pedidos online

Projeto com frontend HTML/CSS/JavaScript publicado em GitHub Pages e backend no Supabase.

## Estrutura

- `docs/`: site público, conta do cliente e painel restrito.
- `supabase/functions/register-customer`: cria a conta do cliente e envia o link de confirmação por e-mail usando Resend.
- `supabase/functions/create-order`: valida produtos, disponibilidade da loja e valores no servidor e cria checkout.
- `supabase/functions/mercadopago-webhook`: confirma pagamentos consultando a API do Mercado Pago.
- `supabase/functions/manage-staff`: convite e remoção de acesso de funcionários, apenas pelo administrador.

## Tecnologias

HTML, CSS, JavaScript, Supabase Auth, PostgreSQL, Supabase Realtime, Supabase Edge Functions e Mercado Pago Checkout Pro.

## Configuração necessária antes de receber pedidos reais

1. No Supabase, configure a confirmação de e-mail em Authentication > Providers > Email.
2. Em Authentication > URL Configuration, inclua a URL pública do GitHub Pages nas Redirect URLs.
3. Configure os segredos das Edge Functions (não coloque tokens no frontend):
   - `MERCADOPAGO_ACCESS_TOKEN`: Access Token de produção da aplicação do Mercado Pago.
   - `SITE_URL`: URL HTTPS completa do site, `https://restaurantedorildo.com.br`.
4. Faça deploy das funções com Supabase CLI:
   ```bash
   npx supabase login
   npx supabase link --project-ref gqkkcnouhzhktdsonecg
   npx supabase secrets set MERCADOPAGO_ACCESS_TOKEN=SEU_ACCESS_TOKEN SITE_URL=https://restaurantedorildo.com.br
   npx supabase functions deploy create-order
   npx supabase functions deploy manage-staff
   npx supabase functions deploy mercadopago-webhook --no-verify-jwt
   ```
5. No painel de desenvolvedor do Mercado Pago, configure o webhook de pagamentos para:
   `https://gqkkcnouhzhktdsonecg.supabase.co/functions/v1/mercadopago-webhook`
6. Ative GitHub Pages em Settings > Pages > Deploy from a branch > main > /docs.

## Segurança

- A chave publishable do Supabase está no frontend; isso é esperado. Nunca publicar a service_role key.
- A criação do pedido recalcula preços e totais consultando o banco.
- O retorno do checkout não aprova pagamentos. O webhook consulta a API do Mercado Pago antes de atualizar o pagamento.
- O acesso ao painel depende do papel `employee` ou `admin` no perfil, validado também pelas políticas RLS.
- O perfil do cliente só pode alterar nome e telefone; o papel não pode ser alterado pelo próprio usuário.

## Antes de operar

Faça testes completos com credenciais de teste do Mercado Pago, confirme e-mail, teste pedidos, recusas, reembolsos e permissões. Só depois troque para credenciais de produção.
