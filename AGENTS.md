# AGENTS.md

A NestJS server and a chat page where a Korean-speaking user asks an AI agent to work on websites in a Kernel cloud browser, logged in as that user.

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

Nest's packages are ESM only, and this project is ESM too: relative imports end in `.js`, `__dirname` doesn't exist (use `import.meta.dirname`), and tests run on Vitest, so mocks are `vi.fn()`, not `jest.fn()`.

This project follows a layered layout, `adapter → application → domain`, with `lib` usable from anywhere. The linter refuses an import against that direction.

| Folder | Holds |
|---|---|
| `src/adapter/inbound-service` | one controller class per endpoint |
| `src/adapter/outbound` | database, Kernel, Claude and browser code behind a port |
| `src/application/handler`, `port`, `service` | use cases, their interfaces, shared logic |
| `src/domain` | types and value objects without packages |
| `src/lib` | utilities without business meaning |
| `public` | the chat page the server serves: `index.html`, `app.js`, `style.css` |
| `resources/script` | `prepare` (points git at `.githooks`, run by `pnpm install`), `check` (the one check of the project: format, lint, type check and build at the same time, then the tests; `pnpm check`), `start` (migrates, then runs the server; the Docker image starts through it), and the programs a person runs by hand, `migrate`, `create-user` and `setup-kernel`; they are built with `src` into `dist/resources/script/` and may import from `src` with `@/` |
| `resources/sql` | table definitions, one numbered file per migration; a new file is listed in `src/adapter/outbound/kysely/migrations.ts` |
| `docker` | `production/Dockerfile` (the image, one container only) and `local/compose.yaml` (PostgreSQL and the server on this machine) |
| `.githooks` | `pre-commit` runs `resources/script/check` |
| `.github/workflows` | `integration.yml` runs the check on pull requests and on `main` |
| `.vscode` | editor settings, recommended extensions, and debug launches for the server and the current spec |

Only `src/adapter/outbound/kernel` imports `@onkernel/sdk`, only `src/adapter/outbound/claude` imports `@anthropic-ai/sdk`. Tests mirror `src` under `test/` as `*.spec.ts`, end-to-end tests are `test/e2e/*.e2e-spec.ts`; Vitest runs them (`pnpm test`, `pnpm test:e2e`). Imports across folders use the alias `@/`.

When a task says how to test, follow it. When it says nothing, cover the behaviour you change with focused tests rather than adding broad e2e suites.
