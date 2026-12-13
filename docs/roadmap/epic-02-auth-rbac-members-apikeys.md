# Epic 02 — Autenticação, Sessões, CSRF, RBAC, Membros e API Keys (Etapas 3A e 3B)

- **Status:** ✅ Concluído
- **Fase:** Etapas 3A e 3B
- **Evidência Git:** `527945c` → `5c33450` (consolidado em `d49f61e`)
- **Issue GitHub:** [#2](https://github.com/devstackinfra-dev/stackinfra-sign/issues/2) (Epic Master: [#11](https://github.com/devstackinfra-dev/stackinfra-sign/issues/11))

## Objetivo

Implementar autenticação segura de usuários com Argon2id e sessões em cookie, proteção CSRF e rate limiting atômico, além do modelo completo de RBAC, gestão de membros, convites de organização, troca atômica de tenant e API Keys com escopos.

## Escopo Entregue

### Etapa 3A — Autenticação, Sessões, CSRF e Rate Limit
- [x] Endpoints `POST /auth/register`, `POST /auth/login`, `POST /auth/logout` e `GET /auth/me`.
- [x] Hash de senhas com Argon2id, normalização de e-mail e cookies `HttpOnly`, `Secure` (produção), `SameSite=Lax`.
- [x] Proteção CSRF e rate limiting atômico via `auth_rate_limits` (`0002_auth_rate_limits.sql`).
- [x] Funções `SECURITY DEFINER` sob role dedicada `stacksign_auth_lookup` (`NOLOGIN`, `NOBYPASSRLS`) com políticas RLS escopadas por GUC (`0003_auth_lookup_functions.sql`, `0004_harden_auth_lookup_nobypassrls.sql`).

### Etapa 3B — RBAC, Membros, Convites, Tenant Switch e API Keys
- [x] RBAC completo (`owner`, `admin`, `member`, `viewer`) com isolamento administrativo e proteção concorrente contra remoção/rebaixamento do último `owner` (`5c33450`).
- [x] Endpoints de membros (`GET/PATCH/DELETE /members`), convites (`GET/POST /members/invitations`, `POST /members/invitations/{id}/revoke`, `POST /invitations/accept`) e migrações `0005` e `0006`.
- [x] Troca atômica de organização ativa (`GET /tenants`, `POST /tenants/switch`).
- [x] API Keys (`GET/POST /api-keys`, `POST /api-keys/{id}/revoke`) no formato `stk_<prefixo>_<segredo>` com hash no banco, escopos e rate limit próprio (`72f8f8e`).

## Pendência Conhecida (Registrada em Contrato)

- A aceitação de convites (`POST /invitations/accept`) exige `users.email_verified_at IS NOT NULL`. O fluxo real de envio e confirmação de e-mail será entregue junto ao adaptador `EmailProvider` no **Epic 06** (sem simulação automática).
