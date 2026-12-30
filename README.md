# tracker

A work tracker that AI harnesses (Claude and Codex) can read and update through MCP.
Work is a tree of epics, features, tasks and subtasks, and every item can have AI sessions. The tracker works
out what is ready, forecasts dates from session estimates, and gives every session a brief with all
the context it needs.

The first tracker is **KMR** (the Kimora cube). Live at https://tracker.aws.karman.dev.
Each deployment is one file in `infra/deployments/` (see [Another deployment](#another-deployment)); nothing else
in the code knows a host name. The title shown in the app is set in **Settings > General**.

## Layout

| Path | What |
|---|---|
| `packages/core` | Data model, the logic that works things out (ready, waiting, forecast, warnings), the session brief, and the framework guides. Used by both the Lambdas and the web app. |
| `packages/backend` | DynamoDB store, the MCP server (`src/mcp`), the web API (`src/api`), and the seed script. |
| `packages/web` | The web app (Vite). For now: sign in, Continue and Ready lists. |
| `infra` | CDK app with three stacks: `tracker-certificate` (us-east-1), `tracker` (eu-west-1) and `tracker-github` (the GitHub Actions deploy role). |
| `scripts/deploy.sh` | Deploys `tracker-certificate`, `tracker` and the web app. Used by hand and by GitHub Actions. |
| `.github/workflows` | `deploy.yml` deploys every push to `main`; `test.yml` checks pull requests. |

## Architecture

The KMR deployment, with its names (another deployment has its own prefix and address):

```
tracker.aws.karman.dev -> CloudFront (tracker-web)
  /         -> S3 tracker-web-343891447419 (web app)
  /api/*    -> HTTP API tracker-http-api -> Lambda tracker-api   (Cognito JWT, user pool tracker-users)
  /mcp      -> HTTP API tracker-http-api -> Lambda tracker-mcp   (harness key: Authorization: Bearer trk_…)
both Lambdas -> DynamoDB tracker-data (+ index tracker-key-index)
every night 02:00 UTC: rule tracker-nightly-backup -> Lambda tracker-backup
  -> s3://tracker-backups-343891447419/tracker-data/<yyyy-mm-dd>.json.gz (kept 365 days)
```

- Every AWS resource with a name is called `<prefix>-*` (`tracker-*` for KMR); construct ids are UpperCamelCase.
- No CDK custom resources: the certificate ARN goes from `tracker-certificate` to `tracker` through the deploy script.
- MCP runs stateless over Streamable HTTP: one JSON-RPC message per POST, a JSON answer, no SSE.
- Harness keys are stored only as a SHA-256 hash. Each harness has its own key, so every change shows who made it.
- One DynamoDB table: `pk = TRACKER#<id>`, `sk = SETTINGS | ITEM#<id> | WEEK#<date> | HARNESS#<id>`. Items carry a `version` so two writers can't overwrite each other.

## First deploy

1. **Upgrade the CDK bootstrap** (eu-west-1 is at version 10, us-east-1 at 19). This updates the shared
   `CDKToolkit` stack in both regions; its resources keep CDK's own `cdk-hnb659fds-*` names.
   ```sh
   npm ci
   cd infra && npx cdk bootstrap aws://343891447419/eu-west-1 aws://343891447419/us-east-1
   ```
2. **Deploy:** `npm run deploy`
3. **Create your login** (you'll get a temporary password by email):
   ```sh
   aws cognito-idp admin-create-user --region eu-west-1 --user-pool-id <UserPoolId output> \
     --username <your email> --user-attributes Name=email,Value=<your email> Name=email_verified,Value=true
   ```
4. **Create the KMR tracker and the harness keys** (each key is printed once):
   ```sh
   AWS_REGION=eu-west-1 npm run seed
   ```

After that, add other people from **Settings > Access** in the web app. Everyone in the user pool can sign in
and works in the same tracker. Cognito sends the invite with its default sender, which allows 50 emails a day.

## Deploy from GitHub Actions

Every push to `main` runs `.github/workflows/deploy.yml`, which assumes the role `tracker-github-deploy`
through GitHub's OIDC provider (no AWS keys in GitHub). Set it up once, by hand:

```sh
aws iam list-open-id-connect-providers   # is token.actions.githubusercontent.com already there?
cd infra
npx cdk deploy GithubStack                                   # creates the provider and the role
npx cdk deploy GithubStack -c githubOidcProviderArn=<arn>    # or: reuse the provider that exists
```

The workflow deploys the `kmr` deployment (`DEPLOYMENT: kmr` in `deploy.yml`).
The role can only be assumed from `main` of `simonkarman/tracker`. GitHub identifies the repo by its immutable ids (`repo:simonkarman@3499833/tracker@1475928121:ref:refs/heads/main`, set in `infra/lib/config.ts`), because repos created after 15 July 2026 use that format. It deploys through the CDK bootstrap
roles and may also read stack outputs, upload the web app and invalidate CloudFront, for every deployment
in `infra/deployments/` in its account (redeploy `GithubStack` by hand after adding one).

## Another deployment

1. Copy `infra/deployments/kmr.json` to `infra/deployments/<name>.json` and change it: the web address
   (`domainName`, inside the hosted zone `zoneName` / `hostedZoneId`), a `prefix` for all AWS names that is
   unique in the account, the `trackerId`, and a `cognitoDomainPrefix` that is unique in the region.
2. Deploy it: `DEPLOYMENT=<name> npm run deploy` (bootstrap the account first if it is a new one).
3. Create your login with the `admin-create-user` command above, using the new `UserPoolId`.
4. Sign in. The first sign-in creates the tracker and asks for its title and, if you like, dates for the timeline (such as a release).

To deploy it from GitHub Actions too, add a job or a matrix entry with its `DEPLOYMENT` (and role, if it is in another account).

## Deleting and restoring

Deleting an item also deletes everything under it. For 48 hours the deletion can be undone as a whole,
from Settings > Backups in the web app or with the MCP tools `list_deleted` and `restore_deleted`.
Restoring also puts back the dependencies other items had on it. Deleted items are kept as
`DELETED#<id>` records; DynamoDB's TTL (`expiresAt`) removes them after 48 hours. A deletion whose
parent was deleted later can only come back after that parent is restored.

## Backups

Every night `tracker-backup` writes the whole table as one gzipped JSON file to
`s3://tracker-backups-343891447419/tracker-data/<date>.json.gz`. Settings > Backups in the web app
lists them and can make one now, download one as JSON, restore one from S3 or from a downloaded
file, and delete one. A restore there puts back the tracker's settings, items, weeks and recently
deleted items, removes records made since, and leaves harnesses and keys alone. It first makes a
`-before-restore` backup, so it can be undone.

From a terminal, the restore script writes every record of a backup back (records made since stay):

```sh
AWS_REGION=eu-west-1 npm run restore -- 2026-11-29          # dry run: shows what's in it
AWS_REGION=eu-west-1 npm run restore -- 2026-11-29 --yes    # writes it back into tracker-data
```

## Connect the harnesses

The MCP URL is `https://tracker.aws.karman.dev/mcp`. Every harness sends `Authorization: Bearer <its key>`.

- **Claude** (app, desktop, mobile): Settings > Connectors > Add custom connector, with the URL above and
  a request header `Authorization: Bearer trk_…` (static headers are in beta).
- **Codex** (`~/.codex/config.toml`):
  ```toml
  [mcp_servers.tracker]
  url = "https://tracker.aws.karman.dev/mcp"
  bearer_token_env_var = "TRACKER_CODEX_KEY"
  ```

Start and Continue chat open the app itself (`packages/core/src/links.ts`): Claude Desktop or the Claude app, and
the Codex app or ChatGPT on a phone. Set the Claude project or Codex folder to open in **Settings > Access**.

Quick check:
```sh
curl -s https://tracker.aws.karman.dev/mcp -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_guides","arguments":{}}}'
```

## MCP tools

| Group | Tools |
|---|---|
| Guides | `list_guides`, `read_guide` |
| Sessions | `start_session`, `link_session`, `end_session`, `get_brief` |
| Items | `get_item`, `find_items`, `list_ready`, `create_item`, `update_item`, `delete_item`, `list_deleted`, `restore_deleted`, `add_dependency`, `remove_dependency`, `add_comment` |

Guides live in `packages/core/src/guides.ts`. They are the same for every tracker; anything
project-specific goes in the tracker's settings or items.

## Develop

```sh
npm test          # core and backend tests (no AWS needed)
npm run typecheck
npm run synth     # cdk synth
npm run dev -w @tracker/web   # web app on http://localhost:5173; set clientId in packages/web/public/config.json first
```
