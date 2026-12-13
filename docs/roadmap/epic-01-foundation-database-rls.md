# Epic 01 — Fundação da Plataforma, Banco Multi-Tenant e RLS (Etapas 1 e 2)

- **Status:** ✅ Concluído
- **Fase:** Etapas 1 e 2
- **Evidência Git:** `e9a30bb` → `0885fe3` (consolidado em `d49f61e`)
- **Issue GitHub:** [#1](https://github.com/devstackinfra-dev/stackinfra-sign/issues/1) (Epic Master: [#11](https://github.com/devstackinfra-dev/stackinfra-sign/issues/11))

## Objetivo

Estabelecer o repositório independente `stackinfra-sign`, a arquitetura modular em Next.js + TypeScript, o banco PostgreSQL 16 com Drizzle ORM, a separação de roles (`stacksign_admin` vs `stacksign_app`), o isolamento multi-tenant via RLS (*fail-closed*) e a trilha de auditoria append-only.

## Escopo Entregue

- [x] Scaffold do monólito modular (`src/app`, `src/modules`, `src/infrastructure`, `src/shared`).
- [x] Endpoint de saúde `GET /api/v1/health`.
- [x] Configuração PostgreSQL 16 + Drizzle ORM (`drizzle/migrations/`) com bancos locais separados (`stacksign_dev` e `stacksign_test`) via `docker-compose.yml`.
- [x] Separação estrita de roles: `stacksign_admin` (migrações via `DATABASE_MIGRATION_URL`) e `stacksign_app` (`NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS`).
- [x] Migração `0000_initial_schema.sql`: `users`, `tenants`, `tenant_members`, `sessions`, `api_keys`, `audit_events` com `ON DELETE RESTRICT` e índices iniciados por `tenant_id`.
- [x] Migração `0001_rls_and_security.sql`: `ENABLE` + `FORCE ROW LEVEL SECURITY` em tabelas tenant-scoped, `REVOKE UPDATE, DELETE` + trigger defensivo em `audit_events`.
- [x] Utilitário `withTenantTransaction(db, tenantId, fn)` aplicando `set_config('app.current_tenant_id', ..., true)` por transação.
- [x] Pipeline CI no GitHub Actions com PostgreSQL real e migrador ESM compatível com Node 24 (`9ef86a9`, `0885fe3`).

## Critérios de Aceite (Atendidos)

- Consultas sem `app.current_tenant_id` falham fechadas (*fail-closed*).
- `stacksign_app` não consegue executar `UPDATE` ou `DELETE` em `audit_events`.
- Lint, typecheck, testes de isolamento e build passam no CI.
