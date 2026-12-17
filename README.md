# eMenu Backend

The serverless backend for **eMenu**, a table-ordering system for restaurants. Restaurant owners manage their menu and staff in the [admin console](https://github.com/saJeremyQin/eMenu-admin); waiters take orders at the table in the [mobile app](https://github.com/saJeremyQin/eMenuApp). Both talk to the GraphQL API in this repository.

Everything here runs on AWS in two separate accounts (dev and prod) and is defined in Terraform. Deploys go through GitHub Actions with no stored AWS keys, and production changes wait for a manual approval.

## Highlights

- **Serverless GraphQL API:** AWS AppSync with one Node.js Lambda resolving all queries and mutations, backed by MongoDB Atlas.
- **Multi-tenant by design:** resolvers find the caller's restaurant from their verified Cognito identity, never from client input, so one restaurant can't read or change another's data.
- **Role-based access:** two roles, `boss` (owner) and `waiter`, held in Cognito groups and checked by the resolvers that need them.
- **Image pipeline:** browsers upload straight to S3 through short-lived presigned URLs; an S3-triggered Lambda resizes each image to a 300×300 JPEG.
- **Separate AWS accounts** for dev and prod, with Terraform refusing to run against the wrong one.
- **CI/CD with OIDC:** GitHub Actions assumes IAM roles through OpenID Connect. Pull requests get a read-only plan; production applies need an approval.
- **Email from the product domain:** sign-up codes and waiter invites are sent through Amazon SES from `noreply@emenu.au`, with DKIM, a custom MAIL FROM domain and DMARC.

## Architecture

```
 Admin console (React)          Waiter app (React Native)
          │                               │
          │ Cognito sign-in (JWT)         │
          ▼                               ▼
   ┌──────────────────────────────────────────────┐
   │ AWS AppSync (GraphQL)                         │
   │   auth: Cognito User Pools (+ API key for     │
   │         the public waiter-registration call)  │
   └──────────────────────┬───────────────────────┘
                          ▼
              Lambda: emenu-server ──────────▶ MongoDB Atlas
              (all resolvers)                  (connection string in
                          │                     SSM Parameter Store)
                          └──▶ Amazon SES (waiter invites)

   Cognito User Pool ── post-confirmation trigger ──▶ Lambda: emenu_post_confirmation
     (sign-up emails via SES)                        (creates the user, adds the Cognito group)

   Admin console ──▶ Lambda function URL: presigned-url-generator (verifies the Cognito ID token)
        │                         │ presigned PUT URL
        └──── PUT image ──▶ S3 (raw/) ──event──▶ Lambda: image-processor ──▶ S3 (processed/ 300×300 JPEG)
```

## Tech stack

| Area | Choice |
|---|---|
| API | AWS AppSync (GraphQL), Lambda resolvers on Node.js 24 |
| Database | MongoDB Atlas, Mongoose models shared through a Lambda layer |
| Auth | Amazon Cognito User Pools (`boss` and `waiter` groups); JWT verification with `aws-jwt-verify` |
| Storage | Amazon S3: restaurant logos and dish images, versioned and encrypted |
| Image processing | Jimp (pure JavaScript, no native binaries) |
| Email | Amazon SES with DKIM, custom MAIL FROM and DMARC |
| Secrets and config | AWS Systems Manager Parameter Store |
| Infrastructure as code | Terraform (AWS provider 6.x), remote state in S3 with native locking |
| CI/CD | GitHub Actions with OIDC; plan, approval and apply in one job |

## API

The schema is in [`infra/main/schema.graphql`](infra/main/schema.graphql). The main operations:

| Area | Queries | Mutations | Who |
|---|---|---|---|
| Restaurant | `getRestaurant` | `createRestaurant`, `updateRestaurantInfo`, `updateRestaurantSubscriptionPlan`, `updatePrinterSettings` | boss |
| Menu | `listDishTypes`, `listDishes` | create, update, soft delete and enable/disable dish types and dishes | boss edits; waiters read |
| Staff | `listWaiters` | `inviteWaiter`, `deleteWaiter` | boss |
| Waiter sign-up | | `registerWaiter` (API key, with a one-time invite token) | invited waiter |
| Orders | `listOrders`, `getOrder`, `getTableStatus` | `confirmOrderItems` (waiter); `cancelOrderItem`, `cancelOrder`, `payOrder` (waiter or boss) | waiter and boss |

- **Owners sign up themselves** in the admin console. A Cognito post-confirmation trigger creates their user record and puts them in the `boss` group.
- **Waiters are invited:** the owner enters an email address, the backend emails a one-time link, and the waiter sets a password on the admin site. They're created in the `waiter` group, linked to that restaurant.
- **Orders are built in batches:** a waiter confirms items for a table as the meal goes on (`OrderBatch`), then the order is paid or cancelled.

## Image uploads

1. The admin console sends the user's Cognito ID token to the presigned-URL Lambda (a function URL).
2. The Lambda verifies the token's signature, expiry, issuer and audience, then returns a presigned `PUT` URL that expires after 5 minutes. The file is stored under `public/<type>/<user-sub>/raw/<uuid>.<ext>`: the user's own folder, a random name, and an extension taken from the content type.
3. The browser uploads the file straight to S3. The S3 event triggers the image processor, which writes a 300×300 JPEG to `.../processed/<uuid>.jpg`.
4. The admin console polls for the processed image, then saves its URL on the dish or restaurant.

CORS on the function URL and both buckets allows only listed origins (the admin console, and a local dev server); a wildcard is rejected by a Terraform validation.

## Repository structure

```
infra/
  bootstrap/          Per-account foundation: Lambda code bucket, GitHub OIDC provider, deploy roles
  main/               The application: AppSync, Cognito, Lambdas, S3, SSM
    schema.graphql    GraphQL schema
    mapping-templates/AppSync resolver templates
lambdas/
  emenu_server/       GraphQL resolvers (restaurant, menu, waiters, orders) and auth helpers
  emenu_post_confirmation/  Cognito trigger: creates the user and assigns the group
  presigned_url_generator/  Issues presigned S3 upload URLs after verifying the caller
  image_processor/    Resizes uploaded images
  image_uploader/     Key-naming helper shared by the two image Lambdas
  layers/common_models/     Mongoose models shared by the Lambdas
scripts/              One-off data migrations
```

## Infrastructure

Each environment has its own AWS account. Terraform's `allowed_account_ids` stops a stack from running against the wrong one.

| Stack | What it creates | Applied by |
|---|---|---|
| [`infra/bootstrap`](infra/bootstrap/README.md) | Lambda code bucket, GitHub OIDC provider, one deploy role per repository and environment | hand, once per account (it creates the roles CI uses) |
| `infra/main` | AppSync API and resolvers, Cognito user pool and clients, 4 Lambdas and a layer, 2 S3 buckets, SSM parameters | GitHub Actions |

The MongoDB connection string is a `SecureString` in SSM Parameter Store, encrypted with the AWS-managed SSM key. Terraform creates the parameter with a placeholder and ignores later changes to its value, so the real string is never in the code. It's set once per account with the AWS CLI, and the Lambdas read it at start-up.

## CI/CD

[`terraform-deploy.yml`](.github/workflows/terraform-deploy.yml) builds and deploys everything in `infra/main`:

| Event | What runs |
|---|---|
| Pull request into `dev` | A plan against dev with a read-only role, so the change can be reviewed before merging |
| Push to `dev` | Package the Lambdas that changed, plan, apply to dev |
| Push to `master` | Package, plan, then a GitHub issue asks for approval; apply to prod after it's approved |

- **No stored AWS keys:** each job assumes an IAM role through GitHub's OIDC provider. Each role trusts only this repository and one GitHub Environment.
- **The plan never leaves the runner:** plan, approval and apply run in one job. The repository is public, and a saved plan can contain secrets, so plans are never uploaded as artifacts. The plan text goes to the job summary and the approval issue.
- **Only changed Lambdas are rebuilt:** a Lambda is packaged when its code changed or its zip is missing from the code bucket. A change to the shared layer rebuilds the Lambdas that use it.

## Running Terraform by hand

```bash
cd infra/main
export AWS_PROFILE=emenu-dev
terraform init -backend-config=backend-dev.hcl
terraform plan -var-file=dev.tfvars
```

Use `backend-prod.hcl` and `prod.tfvars` with the prod profile for production. Applies normally go through the pipeline.

## Related projects

- **[eMenu Web](https://github.com/saJeremyQin/emenu-web):** the landing site at [emenu.au](https://emenu.au)
- **[eMenu Admin](https://github.com/saJeremyQin/eMenu-admin):** the web console for restaurant owners
- **eMenu Backend** (this repository)
- **[eMenu App](https://github.com/saJeremyQin/eMenuApp):** the React Native app waiters use at the table

## Branching

`feature/*` → `dev` → `master`. Every change is merged through a pull request; `dev` deploys to the dev account and `master` to production.
