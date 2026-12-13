# StackSign

Plataforma modular de assinaturas digitais da StackInfra (`https://sign.stackinfra.com.br`).

## Documentação de Contrato

Toda decisão arquitetural segue os contratos em `docs/`:

- [BLUEPRINT.md](./docs/BLUEPRINT.md)
- [DATABASE.md](./docs/DATABASE.md)
- [API.md](./docs/API.md)
- [SECURITY.md](./docs/SECURITY.md)
- [DEPLOY.md](./docs/DEPLOY.md)

## Estrutura Modular

```text
src/
├── app/              # App Router (UI e rotas /api/v1)
├── modules/          # Domínios isolados (auth, tenants, envelopes, etc.)
├── infrastructure/   # Adaptadores técnicos (database, storage, queue, etc.)
└── shared/           # Utilitários, validação, erros e componentes UI base
drizzle/
└── migrations/       # Migrações SQL versionadas (schema + RLS)
docker/
└── postgres/         # Inicialização local de bancos e role restrita
```

## Requisitos Locais

- Node.js 22+ (ou 24+)
- npm 10+
- Docker + Docker Compose (ou PostgreSQL 16+ acessível)

## Instalação e Banco Local

```bash
cp .env.example .env
# Preencha POSTGRES_PASSWORD, APP_DB_PASSWORD e URLs em .env
npm install
docker compose up -d --wait
npm run db:migrate
```

## Scripts Disponíveis

- `npm run dev` — inicia o servidor de desenvolvimento Next.js
- `npm run lint` — executa ESLint
- `npm run typecheck` — executa verificação estrita TypeScript (`tsc --noEmit`)
- `npm test` — executa os testes unitários e de integração (Vitest)
- `npm run build` — gera build de produção
- `npm run db:generate` — gera nova migração SQL com `drizzle-kit`
- `npm run db:migrate` — aplica migrações pendentes via `DATABASE_MIGRATION_URL`
