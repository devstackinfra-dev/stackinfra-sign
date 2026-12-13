# StackSign — Contrato de Banco de Dados

**Versão:** 1.0.2 (atualizado na Etapa 2 — Schema inicial e RLS)

## 1. Padrões

- PostgreSQL 16 ou superior.
- Drizzle ORM (`drizzle-orm/node-postgres`) + driver `pg`; migrações SQL versionadas em `drizzle/migrations/`.
- IDs `uuid` gerados com `gen_random_uuid()`.
- Datas armazenadas em UTC (`timestamptz`).
- `tenant_id` obrigatório em toda entidade pertencente a uma organização (`tenant_members`, `sessions`, `api_keys`, `audit_events`).
- Índices compostos iniciados por `tenant_id`.
- `ON DELETE RESTRICT` nas chaves estrangeiras para `tenants` e `users`, impedindo exclusão em cascata de histórico e auditoria.
- RLS como defesa adicional obrigatória (`ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY`), sem substituir autorização na camada de aplicação.

## 2. Separação de Roles e Ambientes

- **Role administrativa / migrações (`stacksign_admin`):** proprietária do banco, usada exclusivamente via `DATABASE_MIGRATION_URL` (e `TEST_DATABASE_MIGRATION_URL`) para executar `npm run db:migrate` e manutenção controlada.
- **Role da aplicação (`stacksign_app`):** usada em runtime (`DATABASE_URL`) e nos testes de integração (`TEST_DATABASE_URL`), configurada com `NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS`.
  - Possui `SELECT, INSERT, UPDATE, DELETE` em `users`, `tenants`, `tenant_members`, `sessions` e `api_keys`.
  - Possui **apenas `SELECT, INSERT`** em `audit_events` (`UPDATE` e `DELETE` revogados + trigger defensivo `audit_events_no_update_delete`).
- **Separação dev vs. testes:** o `docker-compose.yml` local provisiona dois bancos independentes: `stacksign_dev` e `stacksign_test`.

## 3. Entidades Implementadas (Etapa 2)

### `users` (global)
`id`, `email_normalized` (unique), `name`, `password_hash`, `email_verified_at`, `status`, `created_at`, `updated_at`.

### `tenants`
`id`, `name`, `slug` (unique), `status`, `plan_code`, `settings_json`, `created_at`, `updated_at`.

### `tenant_members`
`id`, `tenant_id`, `user_id`, `role` (`owner | admin | member | viewer`), `status` (`active | invited | suspended`), `created_at`.  
Restrição única em `(tenant_id, user_id)` e índice `(tenant_id, status)`.

### `tenant_invitations`
`id`, `tenant_id`, `email_normalized`, `role` (`admin | member | viewer` — `CHECK` no banco impede convite direto como `owner`), `invited_by_user_id`, `token_hash` (unique, SHA-256), `status` (`pending | accepted | revoked | expired` — `CHECK` na migração `0006`), `expires_at`, `accepted_at`, `revoked_at`, `created_at`.  
Índices compostos `(tenant_id, status)` e `(tenant_id, email_normalized)`. Possui `ENABLE` + `FORCE ROW LEVEL SECURITY` e permissão apenas `SELECT, INSERT, UPDATE` para `stacksign_app`.

- **Convite pendente duplicado:** a criação de novo convite é rejeitada com `409 STATE_CONFLICT` quando já existe convite `pending` com `expires_at > now()` para o mesmo `(tenant_id, email_normalized)`. Para reenviar com novo token, o convite anterior deve ser revogado primeiro.
- **Dependência de verificação de e-mail:** a aceitação de convite exige `users.email_verified_at IS NOT NULL`. Como o módulo de envio e confirmação de e-mail ainda não foi implementado na Etapa 3B, contas recém-cadastradas ficam com `email_verified_at = NULL` (sem simulação automática) e não podem aceitar convites até a implementação do fluxo real de verificação de e-mail.
- **Troca de tenant e entrega HTTP:** a criação da nova sessão no tenant destino e a revogação da sessão anterior ocorrem atomicamente na mesma transação PostgreSQL. Contudo, a entrega da resposta HTTP (`Set-Cookie`) ao navegador **não** é atômica com o commit do banco: se a conexão cair após o `COMMIT` e antes de o cliente receber o novo cookie, a sessão antiga já estará revogada e o usuário deverá se autenticar novamente (recuperação segura, sem sessão duplicada ativa).

### `sessions`
`id`, `tenant_id`, `user_id`, `token_hash` (unique), `expires_at`, `revoked_at`, `ip_address`, `user_agent`, `created_at`.  
Índices em `(tenant_id, user_id)` e `(expires_at)`.

### `api_keys`
`id`, `tenant_id`, `name`, `key_prefix`, `secret_hash` (unique), `scopes` (`text[]`), `last_used_at`, `expires_at`, `revoked_at`, `created_at`.  
Índice composto em `(tenant_id, key_prefix)`. O segredo completo nunca é armazenado em texto aberto.

### `documents` (migração `0007_documents_storage.sql`)
`id`, `tenant_id`, `envelope_id` (UUID opcional, **ainda sem vínculo/validação referencial** até a implementação do módulo `envelopes` na Fase 1), `original_filename` (sanitizado), `object_key` (unique, aleatório sem dados pessoais), `storage_provider` (`cloudflare_r2`), `content_type` (`application/pdf`), `size_bytes` (`bigint`), `sha256_hash` (64 chars hex lowercase), `status` (`upload_pending | uploading | validating | available | failed | rejected | deleted` — `CHECK` no banco), `uploaded_by_user_id` (nullable para suporte a API Keys), `created_at`, `validated_at`, `deleted_at`.  
Índices em `(tenant_id, envelope_id)`, `(tenant_id, status)` e `UNIQUE (object_key)`. Possui `ENABLE` + `FORCE ROW LEVEL SECURITY` e permissão apenas `SELECT, INSERT, UPDATE` para `stacksign_app` (`DELETE /documents/{id}` realiza **exclusão lógica** via `deleted_at` e `status = 'deleted'`, sem remoção física imediata no R2). A rotina `reconcileTenantDocuments` (`POST /documents/reconcile`) faz varredura paginada no storage e marca apenas uploads expirados (`< cutoff`) como `failed`, preservando documentos `available` e `deleted`.

### `idempotency_keys` (migração `0007_documents_storage.sql`)
`id`, `tenant_id`, `route`, `idempotency_key`, `request_hash`, `response_status`, `response_body_json` (`jsonb`), `created_at`.  
Índice único `(tenant_id, route, idempotency_key)`. Possui `ENABLE` + `FORCE ROW LEVEL SECURITY` e permissão apenas `SELECT, INSERT` para `stacksign_app`.

### `audit_events` (append-only)
`id`, `tenant_id`, `envelope_id` (nullable até criação de `envelopes`), `signer_id`, `event_type`, `occurred_at`, `actor_type`, `actor_id`, `metadata_json`, `previous_event_hash`, `event_hash`.  
Índices compostos: `(tenant_id, occurred_at)`, `(tenant_id, envelope_id, occurred_at)` e `(tenant_id, event_type)`.

### `auth_rate_limits` (global, sem dados pessoais em texto aberto)
`key_hash` (PK, SHA-256 de IP/identificador), `attempts`, `window_started_at`, `blocked_until`, `updated_at`.  
Índices em `(window_started_at)` e `(blocked_until)` para suporte à limpeza periódica de janelas expiradas. Atualizada de forma atômica via `INSERT ... ON CONFLICT DO UPDATE` para segurança sob concorrência.

> **Limitações da cadeia de hashes:** o encadeamento (`previous_event_hash` → `event_hash`) permite detectar adulteração retroativa de eventos, mas não impede por si só que um usuário administrativo com privilégios de superusuário/owner reescreva toda a cadeia. Para elevar a resistência em produção, combinar com backups imutáveis externos e âncoras periódicas fora do mesmo domínio administrativo.

## 4. Isolamento Multi-Tenant, Transações e Funções `SECURITY DEFINER`

- O contexto de tenant é aplicado exclusivamente no servidor via `withTenantTransaction(db, tenantId, fn)` (`src/infrastructure/database/tenant-context.ts`).
- Internamente, a função abre uma transação (`db.transaction`) e executa `SELECT set_config('app.current_tenant_id', $tenantId, true)` (equivalente parametrizado a `SET LOCAL`).
- Ao concluir (`COMMIT`) ou falhar (`ROLLBACK`), o PostgreSQL descarta automaticamente o setting da conexão, garantindo que conexões reutilizadas no pool `pg` nunca carreguem contexto de outra requisição.
- Sem `app.current_tenant_id` definido, todas as políticas RLS avaliam como `false` (comportamento *fail-closed*).
- **Limitação arquitetural importante:** o uso de variável de sessão customizada (`app.current_tenant_id`) para RLS é apenas uma camada adicional de defesa em profundidade e **não substitui** a autenticação, autorização e filtragem explícita na camada de aplicação. Além disso, **nunca** deve ser executado SQL arbitrário ou não confiável utilizando a role da aplicação (`stacksign_app`), pois código capaz de executar comandos SQL na mesma sessão/transação poderia invocar `set_config` e alterar o contexto do tenant.

### Resolução controlada pré-contexto (`SECURITY DEFINER`)
Durante `login`, `logout` e `me`, o cliente ainda não possui `tenant_id` confiável em contexto (possui apenas `email` no login ou o token opaco da sessão no cookie). Como `tenant_members` e `sessions` possuem `FORCE ROW LEVEL SECURITY`, a aplicação (`stacksign_app`, sem `BYPASSRLS`) não consegue consultá-las diretamente antes de saber o `tenant_id`.

Para preservar o `FORCE ROW LEVEL SECURITY` sem conceder `BYPASSRLS` nem à aplicação nem à role de lookup, foram definidas duas funções `SECURITY DEFINER` (endurecidas na migração `0004` com `NOBYPASSRLS`):
- **Proprietária dedicada:** role `stacksign_auth_lookup` (`NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS`). Por ser `NOLOGIN`, nenhuma conexão externa pode autenticar-se com ela; possui apenas `GRANT SELECT` em `tenant_members` e `sessions`, com políticas RLS específicas `FOR SELECT TO stacksign_auth_lookup` que exigem `app.lookup_user_id` (para `tenant_members`) e `app.lookup_token_hash` (para `sessions`).
- **Funções (`LANGUAGE plpgsql`, sem SQL dinâmico):**
  1. `auth_resolve_user_memberships(p_user_id uuid)` → configura `set_config('app.lookup_user_id', p_user_id::text, true)`, retorna `(tenant_id, role, status)` ativos do `p_user_id` informado e limpa a GUC antes de retornar (e em caso de exceção).
  2. `auth_lookup_session_by_token_hash(p_token_hash text)` → configura `set_config('app.lookup_token_hash', p_token_hash, true)`, retorna `(session_id, tenant_id, user_id, expires_at, revoked_at)` para o `token_hash` exato e limpa a GUC antes de retornar.
  3. `auth_lookup_invitation_by_token_hash(p_token_hash text)` (migração `0005`) → configura `app.lookup_invite_token_hash`, retorna metadados mínimos do convite por `token_hash` e limpa a GUC.
  4. `auth_lookup_api_key_by_secret_hash(p_secret_hash text)` (migração `0005`) → configura `app.lookup_api_key_hash`, retorna `(api_key_id, tenant_id, key_prefix, scopes, expires_at, revoked_at)` por `secret_hash` e limpa a GUC.
- **Endurecimento:** ambas usam `SET search_path = public, pg_temp`, têm `REVOKE ALL ON FUNCTION ... FROM PUBLIC` e `GRANT EXECUTE ... TO stacksign_app`. Após resolver o `tenant_id`, todas as operações subsequentes executam dentro de `withTenantTransaction`.
- **Risco residual da fronteira de confiança:** a GUC personalizada (`app.lookup_user_id` / `app.lookup_token_hash`) **não constitui prova de autenticação**. Como `stacksign_app` possui `EXECUTE` em `auth_resolve_user_memberships(uuid)`, um eventual atacante que já obtivesse execução de SQL arbitrário como `stacksign_app` poderia invocar essa função passando um `user_id` arbitrário e obter os respectivos `(tenant_id, role, status)`. A mitigação no desenho atual depende de (a) nunca executar SQL não confiável com `stacksign_app` e (b) só invocar `auth_resolve_user_memberships` após verificação Argon2id em `loginWithPassword`. Uma evolução futura para eliminar até esse vetor é mover a verificação de senha/identidade para um serviço ou role de autenticação dedicada, sem expor `auth_resolve_user_memberships` à role geral da aplicação.

## 5. Entidades Previstas para Etapas Futuras

Serão adicionadas na Fase 1 conforme o domínio for implementado: `envelopes`, `signers`, `signer_authentications`, `signature_fields`, `outbox_events`, `webhooks`, `webhook_deliveries` e `verification_records`.
