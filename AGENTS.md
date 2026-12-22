# AGENTS.md

`playground-kernel`: a NestJS API (`server/`) and a Vite + React chat page (`front/`) where a Korean-speaking user asks an AI agent to work on websites in a Kernel cloud browser, logged in as that user.

## NestJS

This app's version of NestJS is likely newer than what you know. https://docs.nestjs.com/llms.txt indexes its documentation, with a markdown page per chapter.

The official NestJS agent skills are installed with `npx @nestjs/skills add --agent claude`, which also updates them: the mistakes agents make in Nest apps, with recipes checked on the released packages. An agent loads a skill when a task matches it.

Nest has first-party packages for these, so check them before adding another library or writing your own:

- Databases: [`@nestjs/typeorm`](https://docs.nestjs.com/data/typeorm.md), [`@nestjs/drizzle`](https://docs.nestjs.com/data/drizzle.md), [`@nestjs/mongoose`](https://docs.nestjs.com/data/mongodb.md), [`@nestjs/sequelize`](https://docs.nestjs.com/data/sequelize.md).
- OpenAPI: [`@nestjs/swagger`](https://docs.nestjs.com/openapi/introduction.md). GraphQL: [`@nestjs/graphql`](https://docs.nestjs.com/graphql/quick-start.md). WebSockets: [`@nestjs/websockets`](https://docs.nestjs.com/websockets/gateways.md). Microservices: [`@nestjs/microservices`](https://docs.nestjs.com/microservices/basics.md).
- Sign-in: [`@nestjs/authentication`](https://docs.nestjs.com/security/authentication.md). Permissions: [`@nestjs/authorization`](https://docs.nestjs.com/security/authorization.md). Rate limiting: [`@nestjs/throttler`](https://docs.nestjs.com/security/rate-limiting.md).
- Configuration: [`@nestjs/config`](https://docs.nestjs.com/application/configuration.md). Caching: [`@nestjs/cache-manager`](https://docs.nestjs.com/data/caching.md). Health checks: [`@nestjs/terminus`](https://docs.nestjs.com/reliability/terminus.md). Events inside the app: [`@nestjs/event-emitter`](https://docs.nestjs.com/application/events.md).
- Email: [`@nestjs/mail`](https://docs.nestjs.com/application/mail.md). Files, S3 included: [`@nestjs/storage`](https://docs.nestjs.com/application/file-storage.md). Translations: [`@nestjs/i18n`](https://docs.nestjs.com/application/i18n.md).
- Retries, timeouts and circuit breakers: [`@nestjs/resilience`](https://docs.nestjs.com/reliability/resilience.md).
- Idempotency keys: [`@nestjs/idempotency`](https://docs.nestjs.com/reliability/idempotency.md). Transactional outbox: [`@nestjs/outbox`](https://docs.nestjs.com/reliability/outbox.md). Sending and receiving webhooks: [`@nestjs/webhooks`](https://docs.nestjs.com/http/webhooks.md).
- Queues: [`@nestjs/bullmq`](https://docs.nestjs.com/application/queues.md). Scheduled jobs: [`@nestjs/schedule`](https://docs.nestjs.com/application/task-scheduling.md).
- Running a scheduled job on one instance, and locks: [`@nestjs/locks`](https://docs.nestjs.com/reliability/locks.md). Processes that take days: [`@nestjs/workflows`](https://docs.nestjs.com/reliability/workflows.md).
- Language models, tools and agents: [`@nestjs/ai`](https://docs.nestjs.com/ai/overview.md). MCP servers: [`@nestjs/mcp`](https://docs.nestjs.com/mcp/overview.md).

Validation works with Zod, Valibot, ArkType or any other Standard Schema library, with no classes or decorator metadata: `StandardSchemaValidationPipe` with `@Body({ schema })` or `@Param('id', { schema })` (https://docs.nestjs.com/application/validation.md). `class-validator` still works, through `ValidationPipe`.

Nest's packages are ESM only, and this project is ESM too: relative imports end in `.js`, `__dirname` doesn't exist (use `import.meta.dirname`), and tests run on Vitest, so mocks are `vi.fn()`, not `jest.fn()`. These notes apply to `server/`.

This repository is a pnpm workspace (`server`, `front`). The folders below are inside `server/` unless a path says otherwise. The server follows a layered layout, `adapter → application → domain`, with `lib` usable from anywhere. The linter refuses an import against that direction.

| Folder | Holds |
|---|---|
| `server/src/adapter/inbound-service` | one controller class per endpoint |
| `server/src/adapter/outbound` | database, Kernel, Claude and browser code behind a port |
| `server/src/application/handler`, `port`, `service` | use cases, their interfaces, shared logic |
| `server/src/domain` | types and value objects without packages |
| `server/src/lib` | utilities without business meaning |
| `server/resources/script` | `check` (the check of the server package: format, lint, type check and build at the same time, then the tests), `start` (migrates, then runs the server; the Docker image starts through it), and the programs a person runs by hand, `migrate`, `create-user` and `setup-kernel`; they are built with `src` into `dist/resources/script/` and may import from `src` with `@/` |
| `server/resources/sql` | table definitions, one numbered file per migration; a new file is listed in `src/adapter/outbound/kysely/migrations.ts` |
| `server` | the NestJS package `playground-kernel-server`; the folders above are inside it |
| `front` | the chat page `playground-kernel-front`: Vite + React + TypeScript; `src`, `test`, `nginx`, `Dockerfile` |
| `scripts` | `prepare` (points git at `.githooks`, run by `pnpm install`) |
| `server/docker/production` | `Dockerfile` (the server image, built from the repository root) |
| `front/Dockerfile` | the front image (nginx on 8080) |
| `docker/local` | `compose.yaml` (PostgreSQL, the server and the front on this machine) |
| `.githooks` | `pre-commit` runs `pnpm check` at the root, the one check of the project: every package's `check` script |
| `.github/workflows` | `integration.yml` runs the root check on pull requests and on `main` |
| `.vscode` | editor settings, recommended extensions, and debug launches for the server and the current spec |

Only `src/adapter/outbound/kernel` imports `@onkernel/sdk`, only `src/adapter/outbound/claude` imports `@anthropic-ai/sdk`. Tests mirror `src` under `server/test/` as `*.spec.ts`, end-to-end tests are `test/e2e/*.e2e-spec.ts`; Vitest runs them (`pnpm test`, `pnpm test:e2e`, run in `server/`). Imports across folders use the alias `@/`.

The server is API-only and runs as one process (live runs, links and screenshots are in memory; do not scale out). The page is a separate app calling the API cross-origin: the server allows the origins in `CORS_ORIGINS`, and the dev server of `front/` proxies `/me`, `/conversations` and `/health` to port 3000. React code in `front/` follows `~/.claude/rules/tsx.md`.

Verify finished work from the repository root: `pnpm check` (every package's check; the commit hook and CI run it). Narrower: `pnpm --filter playground-kernel-server test`, `pnpm --filter playground-kernel-server test:e2e`, `pnpm --filter playground-kernel-front test`.

When a task says how to test, follow it. When it says nothing, cover the behaviour you change with focused tests rather than adding broad e2e suites.
