# Epic 07 — Consolidação de PDF Final, Evidências e Recuperação (Etapa 4D)

- **Status:** ⬜ Planejado, não iniciado
- **Fase:** Etapa 4D
- **Dependências:** **Epic 03** (R2 privado), **Subetapa 4A-3** (infraestrutura de Outbox) do Epic 04 e **Epic 06** (fluxo público de assinatura até transição para `finalizing`)
- **Issue GitHub:** [#7](https://github.com/devstackinfra-dev/stackinfra-sign/issues/7) (Epic Master: [#11](https://github.com/devstackinfra-dev/stackinfra-sign/issues/11))

## Objetivo

Implementar o pipeline assíncrono de consolidação do PDF final a partir do documento original imutável e das evidências registradas, com garantia de integridade SHA-256 no Cloudflare R2 antes da transição `finalizing` → `completed`, download autorizado e mecanismo seguro de recuperação.

## Escopo Planejado

- [ ] Consumidor da Outbox para finalização de envelope com renovação de lease (`claim_token` fencing) durante o processamento do PDF.
- [ ] Leitura do documento original em `original/` (imutável) e gravação exclusiva do artefato consolidado em `final/` no R2 privado.
- [ ] Conversão exata das coordenadas normalizadas (`0..1`, origem no canto superior esquerdo) de `signature_fields` para o sistema de coordenadas do PDF.
- [ ] Geração da folha/bloco de evidências de assinatura eletrônica simples (hash do original, identificadores de signatários, timestamps UTC, consentimento versionado, cadeia de auditoria) — sem alegar assinatura avançada ou qualificada ICP-Brasil.
- [ ] Cálculo e conferência do SHA-256 do PDF final após persistência no R2, registro em `envelope_artifacts` (`final_pdf`) e transição atômica do envelope de `finalizing` para `completed`.
- [ ] `GET /api/v1/envelopes/{id}/download`: download autorizado via URL pré-assinada curta **somente** quando o envelope estiver em `completed`, com evento de auditoria.
- [ ] `POST /api/v1/envelopes/{id}/finalize/retry` (`owner`/`admin` ou `member` criador, escopo `envelopes:write`, `Idempotency-Key`): reprocessar finalização travada em `finalizing` de forma idempotente.
- [ ] Testes de integração cobrindo falha intermediária de R2, recuperação via `finalize/retry`, conferência de SHA-256 e imutabilidade do arquivo original.

## Critérios de Aceite

- A transição para `completed` ocorre **somente** após confirmação de persistência do artefato `final_pdf` no R2 e conferência do seu hash SHA-256.
- Reprocessamento (`POST /envelopes/{id}/finalize/retry` ou reentrega pela Outbox) é idempotente e **não** gera artefatos finais duplicados ou inconsistentes.
- Falha entre a persistência do PDF final no R2 e a atualização de estado no PostgreSQL é recuperável de forma segura sem corromper o envelope.
- O artefato original em `original/` permanece rigorosamente imutável (byte-a-byte inalterado).
- `GET /envelopes/{id}/download` rejeita envelopes não concluídos (`409 STATE_CONFLICT`).
