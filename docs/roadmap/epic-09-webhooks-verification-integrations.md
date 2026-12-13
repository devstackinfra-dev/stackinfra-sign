# Epic 09 — Webhooks Assinados, Verificação Pública e Integrações (Pós-Etapa 4)

- **Status:** ⬜ Planejado, não iniciado
- **Fase:** Pós-Etapa 4
- **Dependências:** **Subetapa 4A-3** (Outbox) do Epic 04 e **Epic 07** (finalização e artefato final)
- **Issue GitHub:** [#9](https://github.com/devstackinfra-dev/stackinfra-sign/issues/9) (Epic Master: [#11](https://github.com/devstackinfra-dev/stackinfra-sign/issues/11))

## Objetivo

Entregar integração outbound segura por webhooks assinados com proteção anti-SSRF, consulta pública de verificação limitada por código e adaptadores opcionais de notificação (WhatsApp), preservando isolamento de domínio e privacidade por padrão.

## Escopo Planejado

### Webhooks Outbound
- [ ] Migrations pós-Etapa 4: `webhooks` e `webhook_deliveries` (tenant-scoped com `ENABLE` + `FORCE RLS` e segredos criptografados em repouso e rotacionáveis).
- [ ] Endpoints administrativos de cadastro, listagem, rotação de segredo, pausa/revogação e inspeção de entregas (`POST /webhooks` e rotas associadas).
- [ ] Emissão via Outbox dos eventos contratuais: `envelope.created`, `envelope.sent`, `envelope.viewed`, `signer.authenticated`, `signer.signed`, `signer.rejected`, `envelope.partially_signed`, `envelope.completed`, `envelope.cancelled`, `envelope.expired`.
- [ ] Assinatura HMAC com cabeçalhos `X-StackSign-Event-Id`, `X-StackSign-Timestamp` e `X-StackSign-Signature` (proteção contra replay).
- [ ] Proteção anti-SSRF rigorosa: HTTPS obrigatório por padrão, resolução DNS com bloqueio de IPs privados/loopback/link-local/metadata e **endereços IPv4 mapeados em IPv6** (ex.: `::ffff:127.0.0.1`, `::ffff:169.254.169.254`), proteção contra **DNS rebinding** com **revalidação do endereço de destino efetivamente conectado** (impedindo contorno entre a resolução inicial e a abertura do socket), redirecionamentos desabilitados por padrão, limites estritos de timeout e tamanho de resposta.
- [ ] Backoff exponencial com jitter, limite de tentativas e fila de falhas para inspeção.

### Verificação Pública Limitada
- [ ] Tabela `verification_records` (tenant-scoped com resolução pública segura por código).
- [ ] `GET /api/v1/verification/{code}`: retorna apenas validade do código, estado do envelope e hash SHA-256 do documento final, **sem** expor CPF, telefone, e-mail, IP, geolocalização, conteúdo do PDF ou trilha detalhada.

### Adaptadores Opcionais
- [ ] Adaptador desacoplado de WhatsApp (`WHATSAPP_PROVIDER_*`) sem acoplar regras de domínio à Evolution API ou Chatwoot.

## Critérios de Aceite

- Testes automatizados de SSRF bloqueiam `127.0.0.1`, `169.254.169.254`, ranges RFC 1918, IPv6 loopback/ULA, **endereços IPv4 mapeados em IPv6**, cenários de **DNS rebinding** (com revalidação do destino efetivamente conectado) e redirects maliciosos.
- Verificação pública nunca vaza PII nem permite enumeração de envelopes.
