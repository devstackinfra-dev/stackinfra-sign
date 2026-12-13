# Epic 06 — Assinatura Pública, OTP, Consentimento e Notificações por E-mail (Etapa 4C)

- **Status:** ⬜ Planejado, não iniciado
- **Fase:** Etapa 4C
- **Dependências:** Conclusão das Subetapas **4A-2** (modelagem/migrations) e **4A-3** (infraestrutura de Outbox) do Epic 04, além do **Epic 05** (ciclo de vida de envelopes e signatários)
- **Issue GitHub:** [#6](https://github.com/devstackinfra-dev/stackinfra-sign/issues/6) (Epic Master: [#11](https://github.com/devstackinfra-dev/stackinfra-sign/issues/11))

## Objetivo

Implementar o fluxo público seguro de acesso do signatário (`/signing/{token}/*`), verificação por OTP de uso único, registro imutável de consentimento e manifestação de vontade com proteção contra concorrência e ordem sequencial, além do adaptador `EmailProvider` desacoplado (incluindo verificação real de e-mail para contas/convites).

## Escopo Planejado

### Adaptador de Notificações e Separação de Fluxos de E-mail
- [ ] Adaptador `EmailProvider` desacoplado em `src/modules/notifications` (adaptador fake para testes automatizados + driver SMTP/API real configurável por variáveis `EMAIL_PROVIDER_*`).
- [ ] **Fluxo 1 — Verificação de e-mail da conta do usuário (identidade de conta / organização):** fluxo dedicado para confirmação de endereço de e-mail (`users.email_verified_at`), necessário para desbloquear a aceitação segura de convites de organização (`POST /invitations/accept`), com registro, token e controles de segurança próprios, **sem** simulação automática e **sem** compartilhar tabelas ou estados com o OTP de assinatura.

### Fluxo 2 — Jornada Pública de Assinatura e OTP do Signatário (`/signing/{token}/*`)
- [ ] Resolução pré-contexto de `/signing/{token}` via `signing_lookup_signer_by_token_hash` (mantendo `FORCE RLS`), seguida de `withTenantTransaction` para todas as operações subsequentes e `idempotency_keys`.
- [ ] `GET /signing/{token}`: validar token/expiração/estado e retornar apresentação segura sem vazar dados internos ou permitir enumeração.
- [ ] `POST /signing/{token}/view`: registrar visualização (`viewed_at`) e evento `envelope.viewed` na auditoria.
- [ ] `POST /signing/{token}/otp` (`Idempotency-Key`): gerar desafio OTP de uso único exclusivo para autenticação do signatário na jornada de assinatura (`signer_authentications`), armazenar apenas `challenge_hash`, aplicar rate limit por desafio/destinatário/IP/tenant, cifrar envio em `outbox_delivery_secrets` e enfileirar na Outbox.
- [ ] `POST /signing/{token}/authenticate`: validar OTP com limite de tentativas, expiração curta e consumo único (`consumed_at`), atualizando signatário para `authenticated`.
- [ ] `POST /signing/{token}/sign` (`Idempotency-Key`): exigir autenticação válida e respeito estrito à ordem `sequential`, registrar texto de consentimento versionado em `audit_events` (`signer.signed`) com guarda atômica contra assinatura dupla concorrente; avançar envelope para `partially_signed` ou `finalizing` (enfileirando consolidação do PDF).
- [ ] `POST /signing/{token}/reject` (`Idempotency-Key`): registrar recusa, atualizar signatário e encerrar envelope como `rejected`.
- [ ] Desacoplamento garantido: falha no envio de e-mail jamais reverte assinatura já confirmada; entrega duplicada jamais duplica assinatura nem altera evidências.

## Critérios de Aceite

- Verificação de e-mail da conta do usuário (`users.email_verified_at` para convites) e OTP do signatário (`signer_authentications` para `/signing/{token}/*`) operam como fluxos independentes, com registros, finalidades e controles de segurança próprios.
- Duas requisições concorrentes de `POST /signing/{token}/sign` nunca produzem duas assinaturas.
- Em envelopes `sequential`, signatário fora da vez não consegue assinar (`409 STATE_CONFLICT`).
- OTP e tokens nunca aparecem em logs, erros ou `outbox_events.payload_json`.
- Classificação explícita como **assinatura eletrônica simples** no texto de consentimento e documentação.
