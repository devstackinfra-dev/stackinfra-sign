# Epic 04 — Contratos, Modelagem Relacional, FKs Compostas e Outbox Transacional (Etapa 4A)

- **Status:** 📋 Planejamento documental concluído (**Subetapa 4A-0 em `5f9d554`**; **Subetapa 4A-1 de modelagem detalhada e Subetapas 4A-2/4A-3 de implementação aguardando autorização**)
- **Fase:** Etapa 4A
- **Evidência Git:** `5f9d554` (somente documentação contratual; nenhuma migration ou código da Etapa 4 criado)
- **Issue GitHub:** [#4](https://github.com/devstackinfra-dev/stackinfra-sign/issues/4) (Epic Master: [#11](https://github.com/devstackinfra-dev/stackinfra-sign/issues/11))

## Objetivo

Consolidar os contratos técnicos da Etapa 4, revisar a modelagem relacional detalhada antes de alterar o banco e, após aprovação, implementar a fundação relacional multi-tenant com chaves estrangeiras compostas ponta a ponta (`0008`–`0015`) e a infraestrutura da Outbox transacional no PostgreSQL com proteção criptográfica de segredos temporários de entrega.

## Sequência de Subetapas

| Subetapa | Escopo | Natureza | Status Real |
|---|---|---|---|
| **4A-0** | Contratos técnicos (`docs/`) | Documentação / Contrato | ✅ Concluída (`5f9d554`) |
| **4A-1** | Modelagem detalhada, constraints, índices, RLS e revisão | Planejamento | ⬜ Não iniciada (aguardando autorização) |
| **4A-2** | Migrations `0008`–`0015`, schemas Drizzle e testes | Implementação | ⬜ Não iniciada (aguardando aprovação da 4A-1) |
| **4A-3** | Worker Outbox, criptografia e processamento | Implementação | ⬜ Não iniciada (aguardando conclusão da 4A-2) |

## Escopo por Subetapa

### Subetapa 4A-0 — Contratos Técnicos (`docs/`) — ✅ Concluída (`5f9d554`)
- [x] Atualizar `docs/BLUEPRINT.md` (estados `finalizing` e `voided`, Outbox com `claim_token`, `OUTBOX_PROCESSOR_SECRET`, `APP_ENCRYPTION_KEY`).
- [x] Atualizar `docs/DATABASE.md` (ordem estrita das migrations `0008`–`0015`, FKs compostas ponta a ponta, `signing_lookup_signer_by_token_hash`, ciclo de vida da Outbox e `outbox_delivery_secrets`).
- [x] Atualizar `docs/API.md` (endpoints da Etapa 4, escopos `envelopes:read`/`envelopes:write`, RBAC de `member`, idempotência, `/outbox/process` e `/outbox/{id}/retry`).
- [x] Atualizar `docs/SECURITY.md` e `docs/DEPLOY.md` (segurança de OTP/links, AES-256-GCM com `key_version`, Scheduled Task no Coolify).

### Subetapa 4A-1 — Modelagem Detalhada, Constraints, Índices, RLS e Revisão (Planejamento) — ⬜ Não iniciada
- [ ] Conferir `_journal.json` e a ordem estrita de dependência referencial das migrations `0008`–`0015` sem alterar o banco nem criar código.
- [ ] Especificar e revisar em nível de implementação: tipos exatos de colunas, nulabilidade, valores padrão, `CHECK` constraints (incluindo coordenadas `0..1`, estados e `signer_id IS NULL OR envelope_id IS NOT NULL`), chaves únicas (`UNIQUE (tenant_id, id)` e `UNIQUE (tenant_id, envelope_id, id)`), FKs compostas (`MATCH SIMPLE` vs `ON DELETE RESTRICT`), índices compostos iniciados por `tenant_id`, políticas `ENABLE`/`FORCE RLS`, permissões de `stacksign_app` e definição exata de `signing_lookup_signer_by_token_hash` sob `stacksign_auth_lookup` (`NOBYPASSRLS`).
- [ ] Submeter a modelagem detalhada para revisão e aprovação formal antes de iniciar a implementação em `4A-2`.

### Subetapa 4A-2 — Migrations (`0008`–`0015`), Schemas Drizzle e Testes (Implementação) — ⬜ Não iniciada
- [ ] `0008_envelopes.sql`: tabela `envelopes`, `CHECK` de status (`draft | pending | partially_signed | finalizing | completed | cancelled | expired | rejected | voided`), `UNIQUE (tenant_id, id)`, trigger `BEFORE INSERT` exigindo criação exclusiva em `draft` (e timestamps de ciclo de vida nulos) e RLS.
- [ ] `0009_documents_envelope_fk.sql`: pré-check anti-órfãos, `UNIQUE (tenant_id, id)`, `UNIQUE (tenant_id, envelope_id, id)` e FK composta `(tenant_id, envelope_id) -> envelopes(tenant_id, id)` (`MATCH SIMPLE`) em `documents`.
- [ ] `0010_signers.sql`: tabela `signers`, `UNIQUE (tenant_id, id)`, `UNIQUE (tenant_id, envelope_id, id)`, `UNIQUE (tenant_id, envelope_id, order_index)`, `UNIQUE (tenant_id, envelope_id, email_normalized)`, FK composta para `envelopes` e função `SECURITY DEFINER` `signing_lookup_signer_by_token_hash` sob `stacksign_auth_lookup` (`NOBYPASSRLS`).
- [ ] `0011_signer_authentications.sql`: tabela `signer_authentications` (apenas `challenge_hash`) com FK composta para `signers(tenant_id, envelope_id, id)`.
- [ ] `0012_signature_fields.sql`: tabela `signature_fields` com FKs compostas para `documents(tenant_id, envelope_id, id)` e `signers(tenant_id, envelope_id, id)` + `CHECK` de coordenadas normalizadas `0..1` e anti-`NaN`.
- [ ] `0013_envelope_artifacts.sql`: tabela `envelope_artifacts` (`original_reference` com `document_id NOT NULL` e `final_pdf` único por envelope com `document_id IS NULL`), trigger de imutabilidade `BEFORE UPDATE OR DELETE` em `envelope_artifacts` e trigger `BEFORE UPDATE` em `envelopes` exigindo `final_pdf` + `completed_at` em `completed` e bloqueando reversão.
- [ ] `0014_outbox_events.sql`: roles isoladas `stacksign_outbox_owner` (`NOLOGIN`, `NOBYPASSRLS`) e `stacksign_outbox_runner` (`NOBYPASSRLS`), `outbox_events` (`retry_count`, `total_attempts`, limites e `CHECK` anti-`pending` esgotado), `outbox_delivery_secrets` (tombstone zeroizado + trigger `BEFORE DELETE` >= 30 dias), `outbox_claim_batch` e `outbox_purge_processed`.
- [ ] `0015_audit_envelope_signer_constraints.sql`: FKs compostas opcionais em `audit_events` + `CHECK (signer_id IS NULL OR envelope_id IS NOT NULL)`.
- [ ] Atualizar schemas Drizzle e cobrir com testes de integração reais em PostgreSQL 16 (RLS *fail-closed*, bloqueio cross-tenant e cross-envelope pelas FKs compostas, `signing_lookup_signer_by_token_hash`, isolamento SQL de roles e os 9 critérios de purga/cascade).

### Subetapa 4A-3 — Worker Outbox, Criptografia e Processamento (Implementação) — ⬜ Não iniciada
- [ ] Implementar criptografia autenticada AES-256-GCM (`APP_ENCRYPTION_KEY` com `key_version`) para `outbox_delivery_secrets`.
- [ ] Implementar claim concorrente via `SELECT ... FOR UPDATE SKIP LOCKED`, incremento atômico de `attempts`, recuperação de lease expirado, `claim_token` para fencing, renovação de lease e backoff exponencial.
- [ ] Implementar `POST /api/v1/outbox/process` (exclusivo para `X-Outbox-Secret` / `OUTBOX_PROCESSOR_SECRET` em tempo constante; bloqueado para sessões e API Keys de tenant; retorna apenas contadores).
- [ ] Implementar `POST /api/v1/outbox/{id}/retry` (rearma apenas `failed` sem segredo efêmero descartado; retorna `409 STATE_CONFLICT` caso o segredo tenha sido eliminado).
- [ ] Política de retenção/limpeza de eventos `processed` (30 dias) e testes concorrentes de claim/fencing/backoff.

## Critérios de Aceite

- Modelagem detalhada (`4A-1`) formalmente revisada e aprovada antes de qualquer migration ou código em `4A-2`.
- Testes reais em PostgreSQL comprovam isolamento **cross-tenant** e **cross-envelope** ponta a ponta, incluindo rejeição no banco ao tentar associar um documento pertencente a outro envelope (ex.: em `signature_fields` ou `envelope_artifacts`) ou referenciar signatário/documento de outro tenant.
- Segredos de OTP/convite nunca aparecem em texto aberto em `outbox_events.payload_json` ou logs.
- Worker da Outbox (`4A-3`) comprovadamente seguro sob concorrência simultânea (`SKIP LOCKED` + `claim_token`), renovação de lease e recuperação de falhas.
