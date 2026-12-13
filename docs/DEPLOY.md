# StackSign — Contrato de Deploy

**Versão:** 1.0.1  
**Plataforma:** Coolify + VPS StackInfra

## 1. Domínio e roteamento

- Aplicação: `https://sign.stackinfra.com.br`
- API: `https://sign.stackinfra.com.br/api/v1`
- Não criar `api.sign.stackinfra.com.br` no MVP.
- TLS termina no proxy gerenciado pelo Coolify/Traefik.
- Cookies e links públicos devem usar HTTPS.

## 2. Serviços iniciais

MVP:
1. `stacksign-web`: Next.js, frontend e API.
2. `stacksign-postgres`: banco exclusivo, persistente e não exposto publicamente.
3. Cloudflare R2: bucket privado exclusivo.

Não iniciar com Redis nem worker em container separado. O processamento da Outbox executa no mesmo processo da aplicação por worker lógico com claim concorrente (`SELECT ... FOR UPDATE SKIP LOCKED`, `claim_token` para fencing, renovação de lease e recuperação integrada de leases expirados), backoff exponencial e rotina periódica (`POST /api/v1/outbox/process`) agendada no Coolify como Scheduled Task, autenticada exclusivamente via `X-Outbox-Secret` (`OUTBOX_PROCESSOR_SECRET`). Se a carga ou confiabilidade exigir, separar o worker em serviço próprio usando a mesma imagem e comando distinto, sem alterar os contratos de domínio.

O envio de e-mails (convites e OTP) usa o adaptador desacoplado `EmailProvider`; o provedor SMTP/API real deve ser configurado antes da homologação funcional com usuários externos.

## 3. Variáveis de ambiente

Exemplos de nomes, sem valores:
- `NODE_ENV`
- `APP_URL`
- `DATABASE_URL` (role `stacksign_app`, `NOBYPASSRLS`)
- `DATABASE_MIGRATION_URL` (role `stacksign_admin`, exclusiva para migrações DDL)
- `DATABASE_OUTBOX_URL` (role `stacksign_outbox_runner`, `NOBYPASSRLS`, exclusiva para `outbox_claim_batch` e `outbox_purge_processed`)
- `AUTH_SECRET`
- `APP_ENCRYPTION_KEY` (AES-256-GCM para segredos temporários de entrega na Outbox)
- `OUTBOX_PROCESSOR_SECRET` (autenticação exclusiva da Scheduled Task `/api/v1/outbox/process`)
- `R2_ACCOUNT_ID`
- `R2_ACCESS_KEY_ID`
- `R2_SECRET_ACCESS_KEY`
- `R2_BUCKET_NAME` (com fallback legado `R2_BUCKET` no parser)
- `R2_ENDPOINT`
- `EMAIL_PROVIDER_*`
- `WHATSAPP_PROVIDER_*` (opcional)
- `LOG_LEVEL`

Segredos devem ser cadastrados no gerenciador de variáveis do Coolify, nunca em `.env` versionado, imagem Docker, logs ou documentação.

## 4. Banco e migrações

- Volume persistente dedicado.
- Acesso restrito à rede interna do projeto.
- Backups automáticos e criptografados.
- Executar migrações como etapa controlada do deploy.
- Não executar migrações destrutivas automaticamente sem revisão.
- Testar migração e restauração em homologação.

## 5. R2

- Criar bucket privado exclusivo para StackSign.
- Criar credenciais com escopo mínimo ao bucket.
- Separar prefixos `original/`, `final/`, `attachments/` e `quarantine/`.
- Não habilitar acesso público.
- Definir lifecycle e retenção após validação jurídica e operacional.
- Testar upload, download autorizado, expiração de URL e exclusão conforme política.
- Não registrar URLs pré-assinadas em logs.

## 6. Docker

- Build multi-stage.
- Usuário não-root.
- Dependências de produção apenas na imagem final.
- Healthcheck de aplicação.
- Encerrar processo graciosamente.
- Limites de CPU/memória definidos após observar consumo real.
- Não incluir arquivos de documentos ou segredos na imagem.

## 7. Deploy e rollback

1. Build e testes em CI.
2. Deploy em homologação.
3. Migrações compatíveis.
4. Smoke tests de login, tenant, API e armazenamento.
5. Promoção para produção.
6. Monitoramento pós-deploy.
7. Rollback da imagem se necessário; migrações devem ser compatíveis com a versão anterior sempre que possível.

## 8. Backups e recuperação

- Backup PostgreSQL diário, com retenção definida.
- Backup/versionamento ou estratégia equivalente para objetos R2.
- Cópia de backup fora da VPS.
- Criptografia e controle de acesso.
- Teste periódico de restauração documentado.
- Definir RPO/RTO antes da operação comercial.

## 9. Observabilidade

- Logs JSON sem OTP, tokens, conteúdo documental ou dados pessoais desnecessários.
- `request_id` e correlação de eventos.
- Métricas: erros HTTP, latência, conexões DB, backlog Outbox, falhas de webhook e processamento.
- Alertas para indisponibilidade, falha de backup, fila acumulada e erros de armazenamento.
