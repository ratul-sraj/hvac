# Staging releases

The **Manual staging release** workflow is opt-in (`workflow_dispatch`). It is separate from the existing AWS production workflow and does not run on pushes. It deploys only the static site through the existing S3 + CloudFront path; it does not update Lambda or production resources.

## One-time setup

1. Create a dedicated, private staging S3 bucket whose name begins `loadlens-stage-`, and a staging CloudFront distribution using that bucket as its origin. Keep staging separate from the production bucket and distribution.
2. Configure GitHub Actions OIDC for the staging environment. Add environment variables `AWS_DEPLOY_ROLE_ARN`, `STAGING_BUCKET`, and `STAGING_URL`; `STAGING_DISTRIBUTION_ID` is recommended for cache invalidation, and `AWS_REGION` is optional (defaults to `ap-south-1`). The role needs read/write access to the staging bucket and permission to invalidate only the staging distribution. Do not use the production deploy role unless its policy is separately constrained to staging resources.
3. In the repository, open **Actions → Manual staging release → Run workflow**.

The Node release runner snapshots staging to a temporary workspace, uploads the site pages and assets (including `samples/*.pdf` and `tests/samples/sample-plan.pdf`), invalidates staging CloudFront, waits for that invalidation, then runs `tools/smoke-studio.mjs` against `STAGING_URL`. If an upload or smoke check fails, it restores only keys the release attempted: old keys are copied from the snapshot and new keys are removed individually. It then invalidates staging again. The snapshot is removed when the job ends.

## Boundaries and limitations

- This release path is manual. The workflow has no push trigger and makes no production changes.
- Rollback covers the static S3 objects and edge cache only. It does not roll back Lambda, DNS, distribution configuration, or other services.
- Use an isolated staging bucket and distribution. The script refuses bucket names outside `loadlens-stage-*`; that name check is a guard, not a substitute for an IAM policy scoped to staging.
- The backup lives only for the duration of one job. If the runner is forcibly terminated, automatic rollback cannot finish; the previous snapshot is not a durable backup.
- The staging URL must serve the same root routes and asset paths as the production site because the runner publishes at bucket root.

Run the local AWS-mocked check with `node tests/release-staging.mjs`. It verifies the successful path, failed-smoke rollback, and target guard without AWS credentials or network access.
