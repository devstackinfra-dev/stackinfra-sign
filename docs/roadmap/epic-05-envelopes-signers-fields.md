# Epic 05 — Ciclo de Vida de Envelopes, Signatários e Campos de Assinatura (Etapa 4B)

- **Status:** ⬜ Planejado, não iniciado
- **Fase:** Etapa 4B
- **Dependências:** Conclusão das Subetapas **4A-2** (migrations `0008`–`0015` e schemas) e **4A-3** (infraestrutura de Outbox e criptografia) do Epic 04
- **Issue GitHub:** [#5](https://github.com/devstackinfra-dev/stackinfra-sign/issues/5) (Epic Master: [#11](https://github.com/devstackinfra-dev/stackinfra-sign/issues/11))

## Objetivo

Implementar o núcleo de domínio de gestão administrativa de envelopes, associação de documentos, cadastro de signatários, definição de campos de assinatura, envio idempotente com enfileiramento na Outbox, cancelamento controlado e consulta de auditoria.

## Escopo Planejado

- [ ] Adicionar escopos `envelopes:read` e `envelopes:write` em `API_KEY_SCOPES`.
- [ ] Implementar RBAC estrito para envelopes:
  - `owner` e `admin`: acesso e gestão completos de todos os envelopes do tenant.
  - `member`: criação, edição, envio, visualização, download e `finalize/retry` **apenas** nos envelopes que criou (`created_by_user_id = current_user_id`); proibido acessar, editar ou cancelar envelopes de terceiros.
  - `viewer`: somente leitura (`envelopes:read`).
- [ ] CRUD de envelopes em rascunho: `POST /envelopes` (`Idempotency-Key`), `GET /envelopes` (cursor), `GET /envelopes/{id}`, `PATCH /envelopes/{id}`.
- [ ] Associação e desassociação de documentos `available` do mesmo tenant em rascunho: `POST /envelopes/{id}/documents`, `DELETE /envelopes/{id}/documents/{documentId}`.
- [ ] CRUD de signatários em rascunho (`sequential` ou `parallel`):
  - `POST /envelopes/{id}/signers`
  - `PATCH /envelopes/{id}/signers/{signerId}`
  - `DELETE /envelopes/{id}/signers/{signerId}`
- [ ] CRUD de campos de assinatura em rascunho (`0..1` normalizado):
  - `POST /envelopes/{id}/fields`
  - `PATCH /envelopes/{id}/fields/{fieldId}`
  - `DELETE /envelopes/{id}/fields/{fieldId}`
- [ ] Imutabilidade pós-envio: bloquear qualquer associação/desassociação de documentos, alteração/inclusão/remoção de signatários e edição de campos após o envio do envelope (quando o status deixa `draft`), retornando `409 STATE_CONFLICT`.
- [ ] Envio do envelope: `POST /envelopes/{id}/send` (`Idempotency-Key`) — valida invariantes (ao menos 1 documento `available`, signatários e campos válidos), gera tokens individuais de alta entropia (hash em `signers`), cifra segredos temporários em `outbox_delivery_secrets`, transiciona para `pending`, grava auditoria e enfileira convites na Outbox na mesma transação.
- [ ] Cancelamento controlado: `POST /envelopes/{id}/cancel` (`owner`/`admin`, `Idempotency-Key`), revogando tokens ativos e registrando auditoria.
- [ ] Consulta de auditoria autorizada: `GET /envelopes/{id}/audit` (`envelopes:read`).
- [ ] Guardas de transição de estado no serviço de domínio (proibição de alteração arbitrária de status) + testes unitários e de integração.

## Critérios de Aceite

- `member` recebe `403 FORBIDDEN` ou `404` consistente ao tentar acessar/cancelar envelope de outro usuário.
- Tentativas de associar/remover documentos, signatários ou campos após o envio do envelope são rejeitadas com `409 STATE_CONFLICT`.
- Tokens de assinatura nunca são retornados em listagens administrativas (`GET /envelopes`).
- Reutilização incompatível de `Idempotency-Key` retorna `409 IDEMPOTENCY_CONFLICT`.
