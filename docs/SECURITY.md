# StackSign — Segurança e Conformidade

**Versão:** 1.0.2  
**Este documento é um requisito de engenharia, não um parecer jurídico.**

## 1. Modelo de ameaças

Proteger contra:
- acesso cruzado entre tenants;
- roubo ou reutilização de links;
- brute force de OTP;
- adulteração de documentos ou auditoria;
- exposição de arquivos;
- SSRF em URLs de webhook;
- replay de webhooks;
- abuso de endpoints públicos;
- comprometimento de credenciais e backups;
- acesso administrativo indevido.

## 2. Autenticação e autorização

- Senhas com algoritmo moderno de hash apropriado, como Argon2id, ou provedor de identidade confiável.
- MFA para administradores e recomendado para usuários internos.
- Cookies `HttpOnly`, `Secure`, `SameSite` e proteção CSRF quando aplicável.
- Controle de sessão, revogação e expiração.
- RBAC mínimo: `owner`, `admin`, `member`, `viewer`.
- Autorização verificada no servidor em toda operação.
- API keys armazenadas como hash, com escopos, expiração e revogação.

## 3. OTP e links

- OTP de uso único, curta duração e limite de tentativas.
- Armazenar apenas hash/HMAC do desafio; nunca código em texto aberto.
- Respostas genéricas para evitar enumeração.
- Rate limit por desafio, destinatário, IP e tenant.
- Links de assinatura com token aleatório de alta entropia, armazenado como hash.
- Tokens expiram, podem ser revogados e não devem aparecer em logs, Outbox ou analytics.
- OTP por e-mail/WhatsApp demonstra controle do canal, não identidade civil conclusiva (classificação como assinatura eletrônica simples; não anunciar como avançada ou qualificada).
- Na área pública `/signing/{token}`, a resolução inicial de `(signer_id, envelope_id, tenant_id)` a partir do `access_token_hash` utiliza função `SECURITY DEFINER` dedicada (`stacksign_auth_lookup`, `NOBYPASSRLS`, `SET search_path = public, pg_temp`, sem SQL dinâmico), mantendo `FORCE ROW LEVEL SECURITY` nas tabelas.
- O envio de convites e OTP utiliza adaptador `EmailProvider` desacoplado; em testes usa-se adaptador falso, sendo obrigatório configurar provedor real antes de homologação funcional com destinatários externos.
- Segredos temporários de entrega assíncrona (OTP ou token de convite para envio pela Outbox) são armazenados em `outbox_delivery_secrets` com criptografia autenticada (AES-256-GCM via `APP_ENCRYPTION_KEY`, versionada por `key_version` para rotação futura), `delivery_status` (`pending | sending | sent | failed`), `UNIQUE (tenant_id, delivery_idempotency_key)` e TTL curto; são preservados em falha temporária e eliminados definitivamente após entrega confirmada (`sent`), falha definitiva (`failed`) ou expiração (neste caso, nova tentativa exige emitir novo desafio/token). Resposta desconhecida do provedor nunca conta como entrega confirmada, e o sistema assume entrega *at-least-once* sem duplicar assinaturas ou alterar evidências confirmadas.
- O endpoint operacional `POST /api/v1/outbox/process` aceita exclusivamente `OUTBOX_PROCESSOR_SECRET` (comparação em tempo constante), sendo bloqueado para sessões comuns e API Keys de tenant; a resposta expõe apenas contadores operacionais. O claim global (`outbox_claim_batch`) e a purga de `processed` > 30 dias (`outbox_purge_processed`) executam exclusivamente via role dedicada `stacksign_outbox_runner` (`DATABASE_OUTBOX_URL`, `NOBYPASSRLS`, sem acesso direto a tabelas) sobre funções de propriedade de `stacksign_outbox_owner` (`NOLOGIN`, `NOBYPASSRLS`, sem acesso a `outbox_delivery_secrets`). O retry manual (`POST /api/v1/outbox/{id}/retry`) é estritamente tenant-scoped (`owner`/`admin` em `withTenantTransaction`, sem `OUTBOX_PROCESSOR_SECRET`).
- A falha de entrega de e-mail não pode reverter nem bloquear a transação de assinatura já confirmada; a notificação é recuperada pela Outbox.

## 4. Documentos

- Bucket R2 privado; sem ACL pública.
- Upload com limite de tamanho, MIME validado por conteúdo e proteção contra arquivos malformados.
- Considerar antivírus/sandbox para documentos recebidos.
- URLs pré-assinadas curtas e geradas somente após autorização.
- Original imutável; versões finais separadas.
- SHA-256 calculado no servidor sobre os bytes recebidos.
- Criptografia em trânsito e proteção adequada em repouso.
- Downloads auditados e autorizados.

## 5. Auditoria

- Eventos append-only na aplicação, preenchendo `envelope_id` e `signer_id` nos eventos correspondentes.
- Hash de evento calculado sobre representação canônica e hash anterior.
- Texto de consentimento versionado e registrado no evento de manifestação de vontade (`signer.signed`), sem alteração retroativa.
- Relógio do servidor sincronizado; registrar timestamps UTC.
- Permissões de banco restritas para impedir UPDATE/DELETE pela role da aplicação.
- Backups e âncoras periódicas protegidos contra alteração pelo mesmo domínio administrativo.
- Hash encadeado detecta alterações, mas não impede por si só que um administrador privilegiado reescreva toda a cadeia. Documentar controles adicionais.

## 6. Webhooks e SSRF

- HTTPS obrigatório por padrão.
- Bloquear IPs privados, loopback, link-local, metadata endpoints e destinos internos.
- Resolver DNS e validar endereço de destino; revalidar redirecionamentos e limitar/redirecionamento desabilitado por padrão.
- Limitar tamanho, timeout e tipo de resposta.
- HMAC com segredo por endpoint, timestamp e proteção contra replay.
- Segredos criptografados em repouso e rotacionáveis.

## 7. LGPD e governança

Antes do lançamento, definir:
- papéis de controlador e operador por fluxo;
- bases legais e finalidades;
- aviso de privacidade e transparência;
- minimização de dados;
- retenção por categoria documental e obrigações legais;
- canal para direitos dos titulares;
- contratos com operadores e provedores;
- resposta a incidentes;
- política de backup e descarte;
- avaliação de impacto quando o risco justificar.

Geolocalização deve ser desativada por padrão e só habilitada com justificativa, transparência e avaliação jurídica. Não coletar dado apenas porque é tecnicamente possível.

## 8. Assinaturas e alegações jurídicas

Distinguir claramente:
1. assinatura eletrônica simples;
2. assinatura eletrônica avançada;
3. assinatura eletrônica qualificada ICP-Brasil;
4. selo de integridade da plataforma.

Um certificado da plataforma usado para selar ou assinar tecnicamente um arquivo não equivale à assinatura qualificada do signatário. PAdES é formato/perfil de assinatura PDF, não sinônimo automático de ICP-Brasil.

A classificação jurídica depende do método efetivamente implementado, da identificação, do controle dos meios, da integridade, do contexto e da legislação aplicável. Validar fluxos e materiais comerciais com advogado especializado antes de ofertar como avançados ou qualificados.

## 9. Critérios mínimos antes de produção

- testes de isolamento multi-tenant;
- testes de autorização por recurso;
- testes de OTP, expiração, replay e rate limit;
- testes de integridade de arquivos e auditoria;
- análise de dependências e segredos;
- teste de SSRF em webhooks;
- restauração de backup comprovada;
- revisão de privacidade e termos;
- plano de resposta a incidentes.
