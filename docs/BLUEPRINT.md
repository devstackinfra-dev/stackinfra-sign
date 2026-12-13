# StackSign — Blueprint Técnico

**Versão:** 1.0.2  
**Status:** Contrato atualizado (Etapas 1–3C implementadas; Etapa 4 em consolidação contratual 4A-0)  
**Produto:** StackInfra Sign  
**Domínio:** `https://sign.stackinfra.com.br`

## 1. Objetivo

Construir uma plataforma SaaS independente para criação, envio, assinatura, validação e administração de documentos eletrônicos. O Core deve operar sem dependência de Chatwoot, n8n, Evolution API ou `stackinfra-v2`.

## 2. Decisões arquiteturais

- Repositório Git independente: `stackinfra-sign`.
- Monólito modular em Next.js + TypeScript.
- PostgreSQL isolado, com Drizzle ORM e migrações versionadas.
- API versionada no mesmo domínio: `https://sign.stackinfra.com.br/api/v1`.
- Cloudflare R2 privado para documentos permanentes.
- Outbox transacional no PostgreSQL; sem Redis no MVP.
- Um serviço web/API no primeiro deploy. O processamento assíncrono da Outbox executa por worker lógico no mesmo processo, com claim concorrente (`SELECT ... FOR UPDATE SKIP LOCKED` via role operacional dedicada `stacksign_outbox_runner` / `stacksign_outbox_owner` sem `BYPASSRLS`, com recuperação integrada de leases expirados, `claim_token` para fencing e renovação de lease), backoff exponencial e rotina periódica autenticada por segredo operacional dedicado (`OUTBOX_PROCESSOR_SECRET`), com possibilidade de separação posterior. Segredos temporários de entrega (OTP/convite) usam criptografia autenticada (`APP_ENCRYPTION_KEY` com `key_version`) e descarte somente após entrega confirmada ou encerramento/expiração.
- Coolify como plataforma de deploy.
- Integrações externas por adaptadores e webhooks.

## 3. Princípios

1. Segurança e isolamento multi-tenant desde a primeira migração.
2. Documento original imutável após ingestão.
3. Evidências de auditoria append-only.
4. Toda operação sensível deve ser autorizada no servidor.
5. Idempotência em operações de criação, envio e processamento.
6. Integrações não podem conter regras centrais do domínio.
7. Nenhum segredo, token, certificado ou credencial no Git.
8. Nenhuma promessa de validade universal ou de assinatura qualificada sem os requisitos correspondentes.

## 4. Módulos de domínio

- `auth`: autenticação, sessões e recuperação.
- `tenants`: organizações e configurações.
- `members`: associação de usuários, papéis e permissões.
- `envelopes`: ciclo de vida do processo de assinatura.
- `documents`: ingestão, metadados, hashes e armazenamento.
- `signers`: participantes, ordem e estado individual.
- `authentication`: OTP e fatores de autenticação.
- `signature-fields`: posições e tipos de campos.
- `audit`: eventos append-only e encadeamento de hashes.
- `pdf`: preparação e consolidação dos PDFs.
- `verification`: consulta pública limitada.
- `notifications`: adaptadores de e-mail e WhatsApp.
- `webhooks`: entrega, repetição e histórico.
- `billing`: planos, limites e consumo; pode ficar desativado no MVP.

## 5. Fluxo principal

1. Usuário autenticado cria envelope em estado `draft`.
2. Faz upload do PDF; o servidor valida tipo, tamanho e integridade.
3. O sistema calcula SHA-256 e armazena o original em R2 privado.
4. Usuário cadastra signatários, ordem e campos.
5. Ao enviar, o envelope passa para `pending`; convites são enfileirados na Outbox.
6. Signatário acessa link individual, visualiza o documento e conclui autenticação.
7. O sistema registra consentimento e manifestação de vontade, com evidências.
8. Após todos os signatários exigidos, o sistema finaliza o envelope, gera o PDF final e registra seu hash.
9. O sistema emite eventos e webhooks de conclusão.

## 6. Estados

Envelope: `draft`, `pending`, `partially_signed`, `finalizing`, `completed`, `cancelled`, `expired`, `rejected`, `voided`.

- `finalizing`: estado intermediário obrigatório após todas as assinaturas exigidas, enquanto o PDF final é consolidado e verificado no R2; o envelope só passa para `completed` após persistência e conferência do hash SHA-256 do artefato final.
- `voided`: mantido no modelo e `CHECK` do banco, porém a operação de anulação posterior permanece fora do MVP inicial da Etapa 4.

Signatário: `pending`, `invited`, `viewed`, `authenticated`, `signed`, `rejected`, `expired`.

Transições devem ser validadas por serviço de domínio com guardas atômicas no banco; não aceitar mudança arbitrária de status via atualização genérica. Duas requisições concorrentes não podem assinar duas vezes pelo mesmo signatário nem pular a ordem sequencial.

## 7. Infraestrutura

- Coolify: aplicação e variáveis de ambiente.
- PostgreSQL: banco exclusivo StackSign.
- R2: bucket privado exclusivo, com acesso por credenciais de escopo mínimo.
- Traefik/Coolify: HTTPS e roteamento.
- Backups: banco e objetos, com política de retenção e teste periódico de restauração.
- Observabilidade: logs estruturados, métricas básicas, alertas de falha e rastreabilidade por `request_id`.

## 8. Fora do MVP

- Assinatura ICP-Brasil qualificada.
- Gestão de certificados A1 de clientes.
- Ponte A3/token/cartão.
- Provedores de assinatura em nuvem.
- Microserviços.
- Redis.
- Editor avançado de DOCX.
- White-label com domínio customizado.
- Cobrança recorrente automatizada.

## 9. Critério de arquitetura

A Fase 0 só é aceita quando autenticação, tenant, membros, autorização, migrações, testes de isolamento, Docker e deploy de homologação estiverem funcionais. Telas demonstrativas sem proteção no backend não contam como implementação.
