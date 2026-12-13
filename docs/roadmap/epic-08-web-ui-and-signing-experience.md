# Epic 08 — Painel Web Autenticado e Experiência do Signatário (UI MVP)

- **Status:** ⬜ Planejado, não iniciado
- **Fase:** Frontend MVP (paralelizável por módulo conforme estabilização das APIs 4B–4D)
- **Dependências:** **Epic 05** (gestão de envelopes, signatários e campos), **Epic 06** (jornada pública `/signing/{token}/*` e OTP) e **Epic 07** (acompanhamento de `finalizing`/`completed` e download do PDF final)
- **Issue GitHub:** [#8](https://github.com/devstackinfra-dev/stackinfra-sign/issues/8) (Epic Master: [#11](https://github.com/devstackinfra-dev/stackinfra-sign/issues/11))

## Objetivo

Construir a interface web em Next.js App Router para gestão completa de documentos e envelopes no painel autenticado e a jornada pública de assinatura em `/signing/{token}`, sempre respaldada pela autorização e validação do backend (sem telas demonstrativas sem proteção).

## Escopo Planejado

### Painel Autenticado
- [ ] Fluxos de autenticação: login, cadastro de organização inicial, logout e troca de organização ativa (`/tenants/switch`).
- [ ] Administração da organização: listagem e gestão de membros/papéis (`owner`/`admin`/`member`/`viewer`), emissão/revogação de convites e gestão de API Keys (exibição única do segredo).
- [ ] Biblioteca de documentos: upload de PDF com progresso e tratamento de erros (`DOCUMENT_REJECTED`), listagem, metadados, download autorizado, retry e exclusão lógica.
- [ ] Construtor de envelopes: criação de rascunho, seleção de documentos `available`, cadastro e ordenação de signatários (`sequential`/`parallel`), editor visual de posicionamento de campos sobre páginas do PDF (gerando coordenadas normalizadas `0..1`), revisão e envio.
- [ ] Acompanhamento de envelopes: lista paginada por cursor com filtros de status, detalhes, trilha de auditoria (`/envelopes/{id}/audit`), cancelamento controlado, retry de finalização (`finalizing`) e download do PDF final (`completed`).

### Experiência Pública do Signatário (`/signing/{token}`)
- [ ] Carregamento seguro do documento com aviso transparente de assinatura eletrônica simples e status claro para links expirados/revogados/concluídos (sem vazar detalhes internos).
- [ ] Visualização do PDF e registro de visualização (`/view`).
- [ ] Solicitação e validação de OTP por e-mail (`/otp` + `/authenticate`) com feedback seguro de rate limit/tentativas.
- [ ] Leitura explícita do texto de consentimento versionado, confirmação de assinatura (`/sign`) ou recusa fundamentada (`/reject`).

## Critérios de Aceite

- Toda tela consome exclusivamente `/api/v1/*` com proteção CSRF e verificação de sessão no servidor.
- Nenhuma operação privilegiada aparece ou funciona sem autorização real no backend.
- Responsividade mobile para a jornada pública do signatário.
