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

## 2. Endpoints MVP

| Método | Caminho | Objetivo |
|---|---|---|
| POST | `/envelopes` | Criar envelope |
| GET | `/envelopes` | Listar envelopes do tenant |
| GET | `/envelopes/{id}` | Consultar envelope |
| POST | `/envelopes/{id}/documents` | Enviar PDF original |
| POST | `/envelopes/{id}/signers` | Adicionar signatário |
| POST | `/envelopes/{id}/fields` | Configurar campos |
| POST | `/envelopes/{id}/send` | Enviar para assinatura |
| POST | `/envelopes/{id}/cancel` | Cancelar envelope |
| GET | `/envelopes/{id}/audit` | Consultar auditoria autorizada |
| GET | `/envelopes/{id}/download` | Download autorizado do PDF final |
| GET | `/verification/{code}` | Verificação pública limitada |
| POST | `/webhooks` | Cadastrar endpoint de webhook |

Rotas públicas de assinatura devem usar namespace próprio e tokens de alta entropia, com expiração, revogação e proteção contra enumeração.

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

Operações `POST` com efeitos não repetíveis devem aceitar `Idempotency-Key`. O servidor deve associar a chave ao tenant, rota e hash do corpo, armazenar o resultado e rejeitar reutilização incompatível.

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
