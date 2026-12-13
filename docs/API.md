# StackSign — Contrato de API

**Versão:** 1.0.1  
**Base URL:** `https://sign.stackinfra.com.br/api/v1`

## 1. Convenções

- JSON UTF-8.
- Datas ISO 8601 em UTC.
- IDs opacos UUID.
- Erros com `code`, `message`, `request_id` e detalhes seguros.
- Paginação por cursor.
- Limites de tamanho e frequência documentados.
- Autenticação por sessão no painel e API key com escopos para integrações.
- TLS obrigatório.
- Nunca retornar caminhos internos, segredos, OTP ou metadados sensíveis desnecessários.

## 2. Endpoints Implementados (Etapas 1, 3A, 3B e 3C)

| Método | Caminho | Objetivo |
|---|---|---|
| GET | `/health` | Healthcheck da aplicação |
| POST | `/auth/register` | Cadastro de usuário + organização inicial (`owner`) + sessão |
| POST | `/auth/login` | Autenticação por e-mail/senha + rate limit |
| POST | `/auth/logout` | Revogação de sessão + limpeza de cookie |
| GET | `/auth/me` | Identidade pública da sessão atual |
| GET | `/members` | Listar membros do tenant (sessão ou API Key `members:read`) |
| PATCH | `/members/{memberId}` | Atualizar papel/status do membro (com proteção do último `owner`) |
| DELETE | `/members/{memberId}` | Remover membro e revogar suas sessões no tenant |
| GET | `/members/invitations` | Listar convites do tenant |
| POST | `/members/invitations` | Criar convite (`admin`, `member`, `viewer`) |
| POST | `/members/invitations/{id}/revoke` | Revogar convite pendente |
| POST | `/invitations/accept` | Aceitar convite (exige conta autenticada com e-mail verificado) |
| GET | `/tenants` | Listar organizações ativas do usuário |
| POST | `/tenants/switch` | Troca atômica de organização ativa na sessão |
| GET | `/api-keys` | Listar API Keys do tenant (sessão ou API Key `api_keys:read`) |
| POST | `/api-keys` | Criar API Key (`stk_<prefixo>_<segredo>`, segredo exibido 1x) |
| POST | `/api-keys/{id}/revoke` | Revogar API Key |
| POST | `/documents` | Upload intermediado de PDF (`multipart/form-data` ou `application/pdf`, `Idempotency-Key`, escopo `documents:write`) |
| GET | `/documents` | Listar documentos do tenant (sessão ou API Key `documents:read`) |
| GET | `/documents/{id}` | Consultar metadados do documento |
| GET | `/documents/{id}/download` | Autorizar download e emitir URL pré-assinada GET temporária (`available`) |
| DELETE | `/documents/{id}` | Exclusão **lógica** (`status = 'deleted'`, `deleted_at` preenchido; não remove objeto do R2 imediatamente) |
| POST | `/documents/{id}/retry` | Recuperar/re-enviar documento elegível (`failed`) com escopo de `Idempotency-Key` próprio |
| POST | `/documents/reconcile` | Reconciliação periódica autenticada (sessão `owner`/`admin` ou API Key `documents:write`) de uploads expirados, objetos órfãos e temporários antigos |

> **Nota sobre `envelopeId` e `DELETE`:** enquanto o módulo `envelopes` não for implementado na Fase 1, `envelopeId` é armazenado apenas como UUID opcional sem validação referencial em `envelopes`. A operação `DELETE /documents/{id}` realiza **exclusão lógica** no PostgreSQL, preservando trilha de auditoria e sem exclusão física imediata no Cloudflare R2.
>
> **Execução periódica da reconciliação no Coolify:** configurar uma Scheduled Task (Cron) no Coolify executando `curl -fsS -X POST https://sign.stackinfra.com.br/api/v1/documents/reconcile -H "Authorization: Bearer $STACKSIGN_RECONCILE_API_KEY"`.

## 2.1 Endpoints MVP Previstos (Fase 1+)

| Método | Caminho | Objetivo |
|---|---|---|
| POST | `/envelopes` | Criar rascunho (`Idempotency-Key`, escopo `envelopes:write`) |
| GET | `/envelopes` | Listar envelopes do tenant (escopo `envelopes:read`) |
| GET | `/envelopes/{id}` | Consultar envelope (escopo `envelopes:read`) |
| PATCH | `/envelopes/{id}` | Editar rascunho (`draft`) |
| POST | `/envelopes/{id}/documents` | Associar documento `available` do mesmo tenant |
| DELETE | `/envelopes/{id}/documents/{documentId}` | Desassociar documento do rascunho |
| POST | `/envelopes/{id}/signers` | Adicionar signatário ao rascunho |
| PATCH | `/envelopes/{id}/signers/{signerId}` | Atualizar signatário no rascunho |
| DELETE | `/envelopes/{id}/signers/{signerId}` | Remover signatário do rascunho |
| POST | `/envelopes/{id}/fields` | Criar campo de assinatura (coordenadas normalizadas `0..1`) |
| PATCH | `/envelopes/{id}/fields/{fieldId}` | Atualizar campo no rascunho |
| DELETE | `/envelopes/{id}/fields/{fieldId}` | Remover campo no rascunho |
| POST | `/envelopes/{id}/send` | Validar, enviar e enfileirar na Outbox (`Idempotency-Key`) |
| POST | `/envelopes/{id}/cancel` | Cancelar envelope (`owner`/`admin`, `Idempotency-Key`; `member` não cancela processos de terceiros) |
| POST | `/envelopes/{id}/finalize/retry` | Reprocessar finalização travada em `finalizing` (`owner`/`admin` ou `member` criador, `envelopes:write`, `Idempotency-Key`) |
| GET | `/envelopes/{id}/audit` | Consultar auditoria autorizada (`envelopes:read`) |
| GET | `/envelopes/{id}/download` | Download autorizado do PDF final somente após `completed` (`envelopes:read`) |
| POST | `/outbox/process` | Processar/recuperar lote limitado (`<= 50`) da Outbox; **exclusivo** para credencial interna (`X-Outbox-Secret` / `OUTBOX_PROCESSOR_SECRET`, bloqueado para API Keys de tenant); retorna apenas contadores |
| POST | `/outbox/{id}/retry` | Rearmar evento `failed` **sem registro em `outbox_delivery_secrets`** (inclusive tombstone zeroizado) e com `retry_count < 20` para `pending` (exclusivo para sessão `owner`/`admin` do tenant dono em `withTenantTransaction`, `Idempotency-Key` obrigatório, auditoria `outbox.retry_requested`; rejeita `OUTBOX_PROCESSOR_SECRET`, `member`, `viewer` e API Keys) |
| GET | `/signing/{token}` | Área pública: validar token via `SECURITY DEFINER` e obter apresentação segura |
| POST | `/signing/{token}/view` | Área pública: registrar visualização |
| POST | `/signing/{token}/otp` | Área pública: solicitar OTP (`Idempotency-Key` + rate limit) |
| POST | `/signing/{token}/authenticate` | Área pública: validar OTP de uso único |
| POST | `/signing/{token}/sign` | Área pública: registrar consentimento e assinatura (`Idempotency-Key`) |
| POST | `/signing/{token}/reject` | Área pública: registrar recusa e encerrar envelope (`Idempotency-Key`) |
| GET | `/verification/{code}` | Verificação pública limitada (pós-Etapa 4) |
| POST | `/webhooks` | Cadastrar endpoint de webhook (pós-Etapa 4) |

Rotas públicas de assinatura (`/signing/{token}/*`) usam namespace próprio e tokens individuais de alta entropia (armazenados como hash), com expiração, revogação e proteção contra enumeração, **sem** utilizar API Keys do tenant. O estado `voided` permanece reservado no modelo de banco, sem endpoint de anulação no MVP inicial.

### Escopos e Permissões da Etapa 4
- **API Keys:** adicionar `envelopes:read` e `envelopes:write` a `API_KEY_SCOPES`. API Keys de tenant **não** têm acesso a `/outbox/process`.
- **RBAC:**
  - `owner` e `admin`: acesso e administração completos de todos os envelopes do tenant (criar, editar, enviar, baixar, auditar, cancelar e reprocessar `finalize/retry`).
  - `member`: acesso de criação, edição, envio, visualização, download e `finalize/retry` apenas aos **envelopes que criou** (`created_by_user_id = current_user_id`); **não** pode acessar, alterar ou cancelar envelopes de terceiros (compartilhamento explícito fica para etapa posterior com tabela e políticas próprias).
  - `viewer`: leitura apenas (`envelopes:read`).

## 3. Exemplo de criação

```json
{
  "title": "Contrato de prestação de serviços",
  "external_reference": "CRM-1024",
  "signing_order": "sequential",
  "expires_at": "2027-01-15T23:59:59Z",
  "signers": [
    {
      "name": "João da Silva",
      "email": "joao@example.com",
      "auth_method": "email_otp",
      "order": 1
    },
    {
      "name": "Maria da Silva",
      "email": "maria@example.com",
      "auth_method": "email_otp",
      "order": 2
    }
  ]
}
```

Resposta conceitual: `201 Created`, contendo `id`, `status`, `created_at` e links de acompanhamento autenticados. Não retornar tokens de assinatura em listagens administrativas.

## 4. Idempotência

Operações `POST` com efeitos não repetíveis devem aceitar `Idempotency-Key` (obrigatório na Etapa 4 para criação de envelope, envio, solicitação de OTP, assinatura, recusa, cancelamento e retry de finalização). O servidor deve associar a chave ao tenant, rota lógica específica (incluindo identificador de recurso quando aplicável) e hash do corpo, armazenar o resultado e rejeitar reutilização incompatível (`409 IDEMPOTENCY_CONFLICT`). Nas rotas públicas `/signing/{token}/*`, o token deve ser resolvido primeiro para obter `tenant_id` confiável antes de aplicar a idempotência dentro da transação do tenant.

## 5. Webhooks

Eventos iniciais:
- `envelope.created`
- `envelope.sent`
- `envelope.viewed`
- `signer.authenticated`
- `signer.signed`
- `signer.rejected`
- `envelope.partially_signed`
- `envelope.completed`
- `envelope.cancelled`
- `envelope.expired`

Cabeçalhos sugeridos:
- `X-StackSign-Event-Id`
- `X-StackSign-Timestamp`
- `X-StackSign-Signature`

Assinatura HMAC sobre timestamp e corpo bruto. Rejeitar timestamps fora da janela de tolerância. Consumidores devem deduplicar pelo ID do evento. Repetições usam backoff exponencial com jitter, limite de tentativas e fila de falhas para inspeção.

## 6. Verificação pública

A rota pública informa, no mínimo, se o código corresponde a um registro válido, estado do envelope e hash do documento final, conforme política de privacidade. Não expor CPF completo, telefone, e-mail, IP, geolocalização, conteúdo do documento ou trilha detalhada sem autorização.

## 7. Contrato de erros

Códigos sugeridos:
- `VALIDATION_ERROR`
- `UNAUTHENTICATED`
- `FORBIDDEN`
- `RESOURCE_NOT_FOUND`
- `STATE_CONFLICT`
- `IDEMPOTENCY_CONFLICT`
- `RATE_LIMITED`
- `DOCUMENT_REJECTED`
- `INTERNAL_ERROR`

O corpo de erro não deve incluir stack trace nem detalhes internos em produção.
