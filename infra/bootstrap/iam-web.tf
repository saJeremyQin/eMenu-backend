# ----------------------------------------------------------------------------
# Deploy role for the landing site (emenu-web, https://emenu.au).
#
# The site is a static export in a private S3 bucket behind CloudFront, both
# created by emenu-web's own Terraform. Deploying = upload files + clear the
# CloudFront cache, so unlike the backend and admin roles this one is narrow
# from the start: it can't touch anything except that bucket and distribution.
#
# Created only where web_distribution_id is set (prod).
# ----------------------------------------------------------------------------
locals {
  create_web_role = var.web_distribution_id != null

  # Same naming as emenu-web/infra/prod.tfvars: emenu-web-<env>-<account id>
  web_bucket_arn       = "arn:aws:s3:::emenu-web-${var.environment}-${var.account_id}"
  web_distribution_arn = "arn:aws:cloudfront::${var.account_id}:distribution/${coalesce(var.web_distribution_id, "none")}"
}

# Who may assume the role: only jobs in emenu-web that run in the GitHub
# Environment named after this environment (prod = your approval, master only).
data "aws_iam_policy_document" "web_deploy_trust" {
  count = local.create_web_role ? 1 : 0

  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [aws_iam_openid_connect_provider.github.arn]
    }

    condition {
      test     = "StringEquals"
      variable = "${local.oidc_host}:aud"
      values   = ["sts.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "${local.oidc_host}:sub"
      # GitHub sends one of two subject formats. emenu-web sends the newer one, which adds
      # the numeric owner and repo IDs (a deleted and re-created repo with the same name gets
      # a new ID, so it can't use this role). Trust both, so the role works whichever is used.
      values = [
        "repo:${var.github_owner}/${var.web_repo}:environment:${var.environment}",
        "repo:${var.github_owner}@${var.github_owner_id}/${var.web_repo}@${var.web_repo_id}:environment:${var.environment}",
      ]
    }
  }
}

resource "aws_iam_role" "web_deploy" {
  count = local.create_web_role ? 1 : 0

  name                 = "gha-emenu-web-${var.environment}"
  description          = "GitHub Actions deploy role for the landing site (${var.environment})"
  assume_role_policy   = data.aws_iam_policy_document.web_deploy_trust[0].json
  max_session_duration = 3600
}

# What the role may do: exactly what `aws s3 sync --delete` and
# `aws cloudfront create-invalidation` (+ wait) need.
data "aws_iam_policy_document" "web_deploy" {
  count = local.create_web_role ? 1 : 0

  # sync lists the bucket to compare it with out/
  statement {
    sid       = "ListSiteBucket"
    actions   = ["s3:ListBucket"]
    resources = [local.web_bucket_arn]
  }

  # upload new/changed files; --delete removes files no longer in the build
  statement {
    sid       = "WriteSiteFiles"
    actions   = ["s3:PutObject", "s3:DeleteObject"]
    resources = ["${local.web_bucket_arn}/*"]
  }

  # clear the edge cache after upload, and optionally wait for it to finish
  statement {
    sid       = "InvalidateSiteCache"
    actions   = ["cloudfront:CreateInvalidation", "cloudfront:GetInvalidation"]
    resources = [local.web_distribution_arn]
  }
}

resource "aws_iam_role_policy" "web_deploy" {
  count = local.create_web_role ? 1 : 0

  name   = "deploy-landing-site"
  role   = aws_iam_role.web_deploy[0].id
  policy = data.aws_iam_policy_document.web_deploy[0].json
}
