# Epic 03 — Armazenamento Privado R2, Validação de PDF e Idempotência (Etapa 3C)

- **Status:** ✅ Concluído
- **Fase:** Etapa 3C
- **Evidência Git:** `438b4c9` → `d49f61e`
- **Issue GitHub:** [#3](https://github.com/devstackinfra-dev/stackinfra-sign/issues/3) (Epic Master: [#11](https://github.com/devstackinfra-dev/stackinfra-sign/issues/11))

## Objetivo

Implementar ingestão segura e idempotente de documentos PDF em bucket privado do Cloudflare R2, com validação estrutural isolada, cálculo de SHA-256 no servidor, download via URL pré-assinada auditada e reconciliação periódica de uploads órfãos/expirados.

## Escopo Entregue

- [x] Migração `0007_documents_storage.sql`: tabelas `documents` e `idempotency_keys` com `ENABLE` + `FORCE ROW LEVEL SECURITY` e permissões restritas para `stacksign_app`.
- [x] Upload streaming de PDF via `POST /api/v1/documents` (`multipart/form-data` e `application/pdf`) com `Idempotency-Key`, limites de tamanho e limpeza em abort de stream.
- [x] Validação de integridade/MIME de PDF em Worker Thread dedicado com timeout e controle de concorrência (`564d779`, `8b3ebbc`).
- [x] Cálculo de SHA-256 no servidor e armazenamento em R2 privado com `object_key` aleatório (sem dados pessoais).
- [x] Consulta (`GET /documents`, `GET /documents/{id}`), download autorizado via URL pré-assinada curta com auditoria pós-emissão (`GET /documents/{id}/download`).
- [x] Exclusão lógica (`DELETE /documents/{id}`), retry de upload falho (`POST /documents/{id}/retry`) e reconciliação paginada (`POST /documents/reconcile`).
- [x] Tratamento de queda pós-COMMIT / verificação de estado incerto com testes de integração (`901a770`).
- [x] Pipeline CI de homologação live PostgreSQL 16 + Cloudflare R2 (`cfc60e5`, `d49f61e`).

## Dependência Futura

- A coluna `documents.envelope_id` permanece sem FK referencial até a migração `0009_documents_envelope_fk.sql` no **Epic 04**.
