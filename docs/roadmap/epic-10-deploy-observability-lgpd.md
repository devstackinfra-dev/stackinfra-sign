# Epic 10 — Homologação, Produção no Coolify, Observabilidade, Backups e LGPD

- **Status:** ⬜ Planejado, não iniciado (**nenhum deploy em produção realizado até o momento**)
- **Fase:** Homologação & Go-Live
- **Dependências:** **Epic 07** (para homologação incremental de ponta a ponta); **Epic 07, Epic 08 e Epic 09** (para produção completa)
- **Issue GitHub:** [#10](https://github.com/devstackinfra-dev/stackinfra-sign/issues/10) (Epic Master: [#11](https://github.com/devstackinfra-dev/stackinfra-sign/issues/11))

## Objetivo

Preparar, validar e promover o StackSign para homologação e produção no Coolify (`https://sign.stackinfra.com.br`), atendendo todos os requisitos de containerização, rotinas agendadas, observabilidade, backups verificados, segurança pré-produção e conformidade LGPD.

## Escopo Planejado

### Containerização e Infraestrutura Coolify
- [ ] Dockerfile multi-stage com usuário não-root, dependências apenas de produção, healthcheck `/api/v1/health` e graceful shutdown.
- [ ] Provisionamento isolado no Coolify: `stacksign-web`, `stacksign-postgres` (volume persistente, rede interna, não exposto publicamente) e bucket privado exclusivo no Cloudflare R2 (`original/`, `final/`, `attachments/`, `quarantine/`).
- [ ] Gestão de segredos exclusivamente no Coolify (`DATABASE_URL`, `AUTH_SECRET`, `APP_ENCRYPTION_KEY`, `OUTBOX_PROCESSOR_SECRET`, `R2_*`, `EMAIL_PROVIDER_*`).
- [ ] Scheduled Tasks no Coolify:
  - `POST https://sign.stackinfra.com.br/api/v1/documents/reconcile` (API Key dedicada `documents:write`).
  - `POST https://sign.stackinfra.com.br/api/v1/outbox/process` (cabeçalho `X-Outbox-Secret` com `OUTBOX_PROCESSOR_SECRET`).

### Observabilidade e Backups
- [ ] Logs JSON estruturados com `request_id` e correlação de eventos, validados para nunca registrar OTP, tokens, URLs pré-assinadas, conteúdo documental ou PII desnecessária.
- [ ] Métricas e alertas: erros HTTP, latência, conexões DB, backlog/falhas da Outbox, falhas de webhook e erros de storage.
- [ ] Backup diário criptografado do PostgreSQL com cópia fora da VPS, estratégia de backup/versionamento no R2 e **teste periódico de restauração documentado** com RPO/RTO definidos.

### Segurança Pré-Produção e Governança LGPD (`docs/SECURITY.md` §7 e §9)
- [ ] Validação completa dos critérios mínimos de produção: isolamento multi-tenant, autorização por recurso, OTP/expiração/replay/rate limit, integridade de arquivos/auditoria, SSRF em webhooks, análise de dependências e varredura de segredos.
- [ ] Governança LGPD antes do lançamento comercial: papéis de controlador/operador, bases legais, aviso de privacidade, retenção documental, canal de direitos dos titulares, DPA com operadores e plano de resposta a incidentes.
- [ ] Revisão jurídica de termos e materiais comerciais (garantindo ausência de promessa indevida de assinatura avançada/qualificada).
- [ ] Smoke tests em homologação (login, tenant, upload R2, envio/assinatura/finalização, download e rollback testado) antes da promoção para produção.

## Critérios de Aceite (Separados em Dois Marcos)

### Marco 1 — Homologação Aprovada
- Fluxos completos funcionando ponta a ponta em ambiente de homologação (login, tenant, upload R2, criação/envio de envelope, assinatura pública com OTP, consolidação de PDF final e download autorizado).
- Provedor de e-mail real (`EMAIL_PROVIDER_*`), PostgreSQL dedicado e bucket Cloudflare R2 privado operacionais, com Scheduled Tasks (`documents/reconcile` e `outbox/process`) validadas.
- Backups automatizados e criptografados configurados (PostgreSQL fora da VPS + estratégia para R2) com **teste documentado de restauração e recuperação** em ambiente limpo.

### Marco 2 — Go-Live Aprovado (Produção)
- Checklist de segurança pré-produção (`docs/SECURITY.md` §9) 100% cumprido e verificado.
- Governança LGPD (`docs/SECURITY.md` §7) e revisão jurídica de termos e materiais comerciais concluídas (sem promessa indevida de assinatura avançada/qualificada).
- DNS e TLS validados em `https://sign.stackinfra.com.br`, monitoramento/alertas ativos e procedimento de rollback testado.
- **Definição formal de RPO e RTO** aprovada antes da liberação operacional.
- **Autorização expressa para promoção em produção.**
