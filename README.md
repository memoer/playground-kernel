# Playground Kernel

An API server behind a chat page (a separate app) where a Korean-speaking user asks an AI agent to do work on websites. The agent opens a cloud browser at [Kernel](https://www.kernel.sh), logs in as that user, reads and clicks, and answers in Korean. It asks before it changes anything, according to the permission level the user chose.

- NestJS 12 on Node 26, PostgreSQL 17, Kysely, zod.
- Claude runs the agent. Kernel runs the browsers, the vaults that keep logins, and the replays.
- Passwords never reach the model, a log or the database. Only the page-reading code reads a page.

## Requirements

- Node 26 and pnpm 12
- Docker (the local database, the tests and the image)
- The [Kernel CLI](https://www.kernel.sh/docs) signed in with `kernel login`
- A Kernel API key made by hand (see below)
- Claude: on a machine where you are signed in to Claude Code the SDK uses that account; in Docker it needs `ANTHROPIC_API_KEY`

## Start the server (staging)

```sh
pnpm install
docker compose -f docker/local/compose.yaml up -d database
```

### 1. Make the Kernel key by hand

`pnpm setup:kernel staging` cannot make the key: Kernel refuses `api_keys:create` to a command line signed in with `kernel login` (`Insufficient_scope`). Make it in the dashboard and store it without showing it.

1. Open https://dashboard.onkernel.com, choose the project, and create an API key named `browser-agent-staging`, valid for 90 days.
2. Give it full access, limited to the project (not the organization). Do not use the restricted mode: its permissions cover only Browsers, Profiles, Vaults and Proxies, and the server also needs tasks and reports, which the restricted mode cannot grant.
3. The project id is in `kernel projects list -o json`.
4. In your own terminal (zsh), from the project folder, type the key at a hidden prompt and write the settings file. The key is never printed and never enters your shell history.

```zsh
read -s "KEY?Kernel API key: " && echo
read "PROJECT?Kernel project id: "
(umask 177 && printf 'APP_ENV=staging\nKERNEL_API_KEY=%s\nKERNEL_PROJECT_ID=%s\nDATABASE_URL=%s\n' \
  "$KEY" "$PROJECT" 'postgres://browser_agent:browser_agent@127.0.0.1:5432/browser_agent' > .env.staging)
unset KEY PROJECT
```

`.env.staging` is ignored by git. Do not print or commit it.

### 2. Migrate, create a user, run

```sh
cd server
pnpm build
pnpm migrate:staging
pnpm create-user:staging "Display Name"   # prints the access key once
pnpm start:staging
cd ..
```

Open http://127.0.0.1:3000 and enter the access key. Stop with Ctrl-C; the server deletes its browsers before it exits.

### Docker

```sh
docker compose -f docker/local/compose.yaml up --build
```

This starts the database and the server image on http://127.0.0.1:3000. The server reads `.env.staging` (the same file; add `ANTHROPIC_API_KEY=` to it, since no signed-in Claude account exists in the container) and replaces `DATABASE_URL` with the compose database. The image migrates the database, then starts the server (`resources/script/start`).

## Settings

Read from the environment, `.env.<APP_ENV>` for the package scripts.

| Name | Required | Default | Meaning |
|---|---|---|---|
| `APP_ENV` | yes | | `staging` or `production`. Replays are recorded on `staging` only; access keys start with `bak_stg_` or `bak_prd_`. |
| `DATABASE_URL` | yes | | PostgreSQL connection string. |
| `KERNEL_API_KEY` | yes | | The Kernel key made above. |
| `KERNEL_PROJECT_ID` | yes | | The Kernel project the browsers and vaults belong to. |
| `PORT` | no | `3000` | Listening port. |
| `HOST` | no | `127.0.0.1` | Listening address; Docker sets `0.0.0.0` and publishes only on 127.0.0.1. |
| `ANTHROPIC_API_KEY` | no | | Needed where no signed-in Claude account exists, such as Docker. |
| `CORS_ORIGINS` | no | `http://127.0.0.1:5173,http://localhost:5173,http://127.0.0.1:8080,http://localhost:8080` | Comma-separated exact origins of the chat page that may call the API. |

## Commands

| Command | Does |
|---|---|
| `pnpm check` (root) | Runs the check of every package (server: format, lint, type check and build at once, then the tests); the git hook and CI run this |
| `pnpm build` (root) | Builds every package; the server writes `server/dist/` (`dist/src` is the server, `dist/resources/script` the hand-run programs) |

Run the next commands inside `server/` (or from the root with `pnpm --filter playground-kernel-server <script>`):

| Command | Does |
|---|---|
| `pnpm test`, `pnpm lint`, `pnpm typecheck` | The parts of the check |
| `pnpm start:dev` | Server in watch mode (needs the same environment variables in your shell) |
| `pnpm migrate:<env>`, `pnpm create-user:<env>`, `pnpm start:<env>` | Run with `.env.staging` or `.env.production` |
| `pnpm setup:kernel <env>` | Makes the Kernel project and key through the Kernel CLI; see the limit above |

## Edit what the agent says, in the database

Prompts, sentences, word lists and the known sites live in PostgreSQL, so an edit works from the next run with no release. Open a SQL prompt with:

```sh
docker compose -f docker/local/compose.yaml exec database psql -U browser_agent -d browser_agent
```

**Prompts and sentences** (`agent_texts`) are versioned: the highest version of a key is the one in use, and nothing is overwritten. Keep the placeholders (`{host}`, `{step}`, ...) a key already has; a text without them is refused when the server or a run starts.

```sql
INSERT INTO agent_texts (key, version, content)
VALUES ('prompt.system', (SELECT max(version) + 1 FROM agent_texts WHERE key = 'prompt.system'), 'new text');
```

Go back by inserting the earlier text as the newest version (here version 1):

```sql
INSERT INTO agent_texts (key, version, content)
SELECT key, (SELECT max(version) + 1 FROM agent_texts WHERE key = 'prompt.system'), content
FROM agent_texts WHERE key = 'prompt.system' AND version = 1;
```

**Words** (`agent_words`) tell the code which button labels change data (`change`), only read (`read`, `read_ending`), and which request words mean a shop-owner site (`owner`):

```sql
INSERT INTO agent_words (kind, word) VALUES ('change', '환불요청');
DELETE FROM agent_words WHERE kind = 'change' AND word = '환불요청';
```

**Known sites** (`well_known_sites`) are what `find_site` searches:

```sql
UPDATE well_known_sites SET notes = 'new note' WHERE name = '쿠팡이츠 스토어';
INSERT INTO well_known_sites (name, aliases, category, home_url, login_url, notes)
VALUES ('Example', ARRAY['example']::text[], 'other', 'https://example.com/', NULL, 'note');
```

Words and sites have no versions: to go back, write the earlier value again.

## Folder map

| Folder | Holds |
|---|---|
| `server/src/adapter/inbound-service` | One controller class per HTTP endpoint |
| `server/src/adapter/outbound` | PostgreSQL (Kysely), Kernel, Claude and browser code behind ports |
| `server/src/application` | Use cases (`handler`), their interfaces (`port`) and shared logic (`service`) |
| `server/src/domain` | Types and value objects without packages |
| `server/src/lib` | Utilities without business meaning |
| `server/src/settings.ts` | The environment settings, read and checked at start |
| `server/resources/script` | `check`, `start` (migrates, then runs the server), and the programs a person runs by hand: `migrate`, `create-user`, `setup-kernel` |
| `server/resources/sql` | Table definitions and the first texts, words and sites, one numbered file per migration |
| `server` | The NestJS package `playground-kernel-server` (folders below) |
| `front` | The chat page: Vite + React + TypeScript, built in a later change |
| `docker/local` | The local database and server (`compose.yaml`) |
| `server/docker/production` | The server image (`Dockerfile`; build it from the repository root) |
| `scripts` | `prepare` (points git at `.githooks`, run by `pnpm install`) |
| `server/test` | Specs mirroring `src`; `test/e2e` holds the end-to-end specs |
| `docs/manual-check.md` | The Korean check list for trying 네이버 and 쿠팡이츠 스토어 with a real login |

Imports run `adapter → application → domain`; the linter refuses the other direction. See `AGENTS.md`.

## Limits

- **One server process.** Live runs, links and screenshots are held in memory, so a second process would not see them. Do not scale out.
- **At most 3 users.** Each user has a vault at Kernel, and the Free plan allows 3.
- **One task at a time per user.** A second message while a run is active gets 409 `RUN_IN_PROGRESS`.
- **`allow_all` also pays and deletes.** At that permission level the agent asks nothing before it changes data.
- **Replays only on staging, kept one day.** Production records none.
- **Some sites cannot be reached from Kernel's browsers:** `cardsales.or.kr` and `crefia.or.kr`. 쿠팡 and 요기요 사장님 answered Access Denied on 2026-12-21.
- **No site is refused by name.** The agent tries every site and says honestly when one refuses.
- **Site rules.** 네이버 has blocked logins by AI agents since 2026-12-02, and 쿠팡 has asked for written approval since 2026-12-04, so an account used here may be restricted.

## Production

1. Raise the Kernel plan (Free allows one project and 3 vaults).
2. Sign in again with `kernel login --force` and allow all projects.
3. `pnpm setup:kernel production` makes the project `production`. It cannot make the key (same refusal as staging), so make `browser-agent-production` in the dashboard as above and write `.env.production` with `APP_ENV=production`.
4. `pnpm build`, `pnpm migrate:production`, `pnpm create-user:production "Display Name"`, `pnpm start:production`.

## Manual check

[docs/manual-check.md](docs/manual-check.md) (Korean) walks through the two real-login checks.
