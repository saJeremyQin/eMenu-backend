locals {
  oidc_host = "token.actions.githubusercontent.com"

  # The start of the OIDC subject for each repo, in every form GitHub may send:
  # - "repo:<owner>/<old name>", before the rename;
  # - "repo:<owner>/<new name>", after the rename (what emenu-backend sent on 18 Dec 2026);
  # - "repo:<owner>@<owner id>/<new name>@<repo id>", the ID-based format (what emenu-web
  #   sends after its rename; see variables.tf).
  # Once both repos are renamed and their pipelines pass, the old-name lines can be removed.
  github_subjects = {
    backend = [
      "repo:${var.github_owner}/${var.backend_repo}",
      "repo:${var.github_owner}/${var.backend_repo_new_name}",
      "repo:${var.github_owner}@${var.github_owner_id}/${var.backend_repo_new_name}@${var.backend_repo_id}",
    ]
    admin = [
      "repo:${var.github_owner}/${var.admin_repo}",
      "repo:${var.github_owner}/${var.admin_repo_new_name}",
      "repo:${var.github_owner}@${var.github_owner_id}/${var.admin_repo_new_name}@${var.admin_repo_id}",
    ]
  }

  # Deploy roles trust only jobs that run in the matching GitHub Environment.
  # The prod Environment needs your approval and only allows the master branch.
  deploy_roles = {
    backend = {
      name = "gha-emenu-backend-${var.environment}"
      subs = [for s in local.github_subjects.backend : "${s}:environment:${var.environment}"]
    }
    admin = {
      name = "gha-emenu-admin-${var.environment}"
      subs = [for s in local.github_subjects.admin : "${s}:environment:${var.environment}"]
    }
  }
}

data "aws_iam_policy_document" "deploy_trust" {
  for_each = local.deploy_roles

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
      values   = each.value.subs
    }
  }
}

resource "aws_iam_role" "deploy" {
  for_each = local.deploy_roles

  name                 = each.value.name
  description          = "GitHub Actions deploy role for ${each.key} (${var.environment})"
  assume_role_policy   = data.aws_iam_policy_document.deploy_trust[each.key].json
  max_session_duration = 3600
}

# Broad on purpose while the stacks are still changing. Narrow to the services
# actually used (Lambda, AppSync, Cognito, S3, IAM, ECS, ECR, ELB, ...) after launch.
resource "aws_iam_role_policy_attachment" "deploy_admin" {
  for_each = local.deploy_roles

  role       = aws_iam_role.deploy[each.key].name
  policy_arn = "arn:aws:iam::aws:policy/AdministratorAccess"
}

# ----------------------------------------------------------------------------
# Read-only role for `terraform plan` on pull requests (dev only).
# GitHub doesn't issue OIDC tokens to PRs from forks, so only PRs from branches
# in these repos can use it.
# ----------------------------------------------------------------------------
data "aws_iam_policy_document" "plan_trust" {
  count = var.create_plan_role ? 1 : 0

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
      values = [
        for s in concat(local.github_subjects.backend, local.github_subjects.admin) : "${s}:pull_request"
      ]
    }
  }
}

resource "aws_iam_role" "plan" {
  count = var.create_plan_role ? 1 : 0

  name                 = "gha-emenu-plan-${var.environment}"
  description          = "GitHub Actions read-only role for terraform plan on pull requests"
  assume_role_policy   = data.aws_iam_policy_document.plan_trust[0].json
  max_session_duration = 3600
}

resource "aws_iam_role_policy_attachment" "plan_readonly" {
  count = var.create_plan_role ? 1 : 0

  role       = aws_iam_role.plan[0].name
  policy_arn = "arn:aws:iam::aws:policy/ReadOnlyAccess"
}

# Plan reads state and takes the S3 lock (a .tflock object next to the state).
# It may write and delete lock files only, never state.
data "aws_iam_policy_document" "plan_state" {
  count = var.create_plan_role ? 1 : 0

  statement {
    sid       = "ListStateBucket"
    actions   = ["s3:ListBucket"]
    resources = [local.state_bucket_arn]
  }

  statement {
    sid       = "ReadState"
    actions   = ["s3:GetObject"]
    resources = ["${local.state_bucket_arn}/*"]
  }

  statement {
    sid       = "LockFilesOnly"
    actions   = ["s3:PutObject", "s3:DeleteObject"]
    resources = ["${local.state_bucket_arn}/*.tflock"]
  }
}

resource "aws_iam_role_policy" "plan_state" {
  count = var.create_plan_role ? 1 : 0

  name   = "terraform-state-read-and-lock"
  role   = aws_iam_role.plan[0].id
  policy = data.aws_iam_policy_document.plan_state[0].json
}
