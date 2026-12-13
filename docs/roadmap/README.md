# StackSign — Product Roadmap (Epic Master)

**Repositório:** `devstackinfra-dev/stackinfra-sign`  
**Domínio alvo:** `https://sign.stackinfra.com.br`  
**Baseline verificada:**
- **Etapas 1, 2, 3A, 3B e 3C concluídas e integradas:** commit `d49f61e`
- **Subetapa 4A-0 (contratos técnicos da Etapa 4) concluída e publicada:** commit `5f9d554`
- **Subetapa 4A-1 (modelagem detalhada — planejamento) e Subetapas 4A-2/4A-3 (implementação):** não iniciadas, aguardando autorização
- **Deploy em produção:** não realizado

---

## Visão Geral

O **StackSign** é uma plataforma SaaS independente da StackInfra para criação, envio, assinatura eletrônica, auditoria e verificação de documentos digitais. O Core opera de forma autônoma em Next.js + TypeScript, PostgreSQL 16 (Drizzle ORM + RLS) e Cloudflare R2 privado, sem dependência de Chatwoot, n8n, Evolution API ou `stackinfra-v2`.

Este roadmap organiza a entrega do produto em **1 Epic Master + 10 Epics** como fonte oficial de planejamento, **sem criar um segundo conjunto de contratos**. Toda especificação normativa permanece exclusivamente em [`docs/`](../):
- [BLUEPRINT.md](../BLUEPRINT.md)
- [DATABASE.md](../DATABASE.md)
- [API.md](../API.md)
- [SECURITY.md](../SECURITY.md)
- [DEPLOY.md](../DEPLOY.md)

---

## Mapa de Epics e Status Real

| # | Epic | Fase / Etapa | Status Real | Referência Git | Documento | Issue |
|---|---|---|---|---|---|---|
| 00 | **Epic Master — StackSign Product Roadmap** | Todas | 🧭 Roadmap estruturado, com execução parcial do produto | `5f9d554` | [README.md](./README.md) | [#11](https://github.com/devstackinfra-dev/stackinfra-sign/issues/11) |
| 01 | [Fundação da Plataforma, Banco Multi-Tenant e RLS](./epic-01-foundation-database-rls.md) | Etapas 1 e 2 | ✅ Concluído | `e9a30bb` → `d49f61e` | [epic-01](./epic-01-foundation-database-rls.md) | [#1](https://github.com/devstackinfra-dev/stackinfra-sign/issues/1) |
| 02 | [Autenticação, Sessões, CSRF, RBAC, Membros e API Keys](./epic-02-auth-rbac-members-apikeys.md) | Etapas 3A e 3B | ✅ Concluído | `527945c` → `d49f61e` | [epic-02](./epic-02-auth-rbac-members-apikeys.md) | [#2](https://github.com/devstackinfra-dev/stackinfra-sign/issues/2) |
| 03 | [Armazenamento Privado R2, Validação de PDF e Idempotência](./epic-03-r2-documents-idempotency.md) | Etapa 3C | ✅ Concluído | `438b4c9` → `d49f61e` | [epic-03](./epic-03-r2-documents-idempotency.md) | [#3](https://github.com/devstackinfra-dev/stackinfra-sign/issues/3) |
| 04 | [Contratos, Modelagem, FKs Compostas e Outbox Transacional](./epic-04-stage4a-schema-fks-outbox.md) | Etapa 4A | 📋 Planejamento documental concluído (4A-0); 4A-1 e implementação (4A-2/4A-3) aguardando autorização | `5f9d554` | [epic-04](./epic-04-stage4a-schema-fks-outbox.md) | [#4](https://github.com/devstackinfra-dev/stackinfra-sign/issues/4) |
| 05 | [Ciclo de Vida de Envelopes, Signatários e Campos de Assinatura](./epic-05-envelopes-signers-fields.md) | Etapa 4B | ⬜ Planejado, não iniciado | — | [epic-05](./epic-05-envelopes-signers-fields.md) | [#5](https://github.com/devstackinfra-dev/stackinfra-sign/issues/5) |
| 06 | [Assinatura Pública, OTP, Consentimento e Notificações por E-mail](./epic-06-public-signing-otp-notifications.md) | Etapa 4C | ⬜ Planejado, não iniciado | — | [epic-06](./epic-06-public-signing-otp-notifications.md) | [#6](https://github.com/devstackinfra-dev/stackinfra-sign/issues/6) |
| 07 | [Consolidação de PDF Final, Evidências e Recuperação](./epic-07-pdf-consolidation-artifacts.md) | Etapa 4D | ⬜ Planejado, não iniciado | — | [epic-07](./epic-07-pdf-consolidation-artifacts.md) | [#7](https://github.com/devstackinfra-dev/stackinfra-sign/issues/7) |
| 08 | [Painel Web Autenticado e Experiência do Signatário (UI MVP)](./epic-08-web-ui-and-signing-experience.md) | Frontend MVP | ⬜ Planejado, não iniciado | — | [epic-08](./epic-08-web-ui-and-signing-experience.md) | [#8](https://github.com/devstackinfra-dev/stackinfra-sign/issues/8) |
| 09 | [Webhooks Assinados, Verificação Pública e Integrações](./epic-09-webhooks-verification-integrations.md) | Pós-Etapa 4 | ⬜ Planejado, não iniciado | — | [epic-09](./epic-09-webhooks-verification-integrations.md) | [#9](https://github.com/devstackinfra-dev/stackinfra-sign/issues/9) |
| 10 | [Homologação, Produção no Coolify, Observabilidade e LGPD](./epic-10-deploy-observability-lgpd.md) | Go-Live / Ops | ⬜ Planejado, não iniciado | — | [epic-10](./epic-10-deploy-observability-lgpd.md) | [#10](https://github.com/devstackinfra-dev/stackinfra-sign/issues/10) |

---

## Sequência de Dependências

```mermaid
flowchart LR
  E1["Epic 01: Fundação & RLS (✅)"] --> E2["Epic 02: Auth, RBAC & API Keys (✅)"]
  E2 --> E3["Epic 03: R2 & Documentos (✅)"]
  E3 --> E4["Epic 04: Etapa 4A — 4A-0 (✅) → 4A-1 → 4A-2 → 4A-3"]
  E4 -- "4A-2 + 4A-3" --> E5["Epic 05: Envelopes, Signatários & Campos"]
  E4 -- "4A-2 + 4A-3" --> E6["Epic 06: Assinatura Pública, OTP & E-mail"]
  E5 --> E6
  E3 --> E7["Epic 07: Consolidação PDF Final"]
  E4 -- "4A-3 (Outbox)" --> E7
  E6 --> E7
  E5 --> E8["Epic 08: UI Web & Experiência do Signatário"]
  E6 --> E8
  E7 --> E8
  E4 -- "4A-3 (Outbox)" --> E9["Epic 09: Webhooks & Verificação Pública"]
  E7 --> E9
  E7 --> E10["Epic 10: Homologação & Go-Live (Coolify / LGPD)"]
  E8 --> E10
  E9 --> E10
```

---

## Princípios e Restrições Inegociáveis

1. **Multi-tenancy e RLS obrigatórios** (`ENABLE` + `FORCE ROW LEVEL SECURITY` e FKs compostas iniciadas por `tenant_id`).
2. **Original imutável e auditoria append-only** com encadeamento de hashes.
3. **Sem segredos em texto aberto** (senhas Argon2id, tokens/OTP/API keys em hash, segredos temporários de entrega cifrados com AES-256-GCM em `outbox_delivery_secrets`).
4. **Classificação jurídica honesta:** OTP por e-mail/WhatsApp caracteriza assinatura eletrônica simples; ICP-Brasil qualificada, certificados A1/A3 e billing automatizado permanecem fora do MVP.
5. **Governança de execução:** nenhum planejamento de modelagem (`4A-1`), migration (`4A-2`) ou código (`4A-3` em diante) inicia sem autorização explícita.
