variable "environment" {
  description = "dev or prod"
  type        = string

  validation {
    condition     = contains(["dev", "prod"], var.environment)
    error_message = "environment must be dev or prod."
  }
}

variable "account_id" {
  description = "The AWS account this environment lives in. Guards against applying to the wrong account."
  type        = string
}

variable "region" {
  type    = string
  default = "ap-southeast-2"
}

variable "github_owner" {
  type    = string
  default = "saJeremyQin"
}

variable "backend_repo" {
  type    = string
  default = "eMenu-backend"
}

variable "admin_repo" {
  type    = string
  default = "eMenu-admin"
}

variable "create_plan_role" {
  description = "Create the read-only role that pull-request plans use. Only dev: PRs never touch prod."
  type        = bool
  default     = false
}

variable "web_repo" {
  type    = string
  default = "emenu-web"
}

# Numeric GitHub IDs, used in the newer OIDC subject format (see iam-web.tf).
# Look them up with: curl -s https://api.github.com/repos/<owner>/<repo> → owner.id, id
variable "github_owner_id" {
  type    = string
  default = "102841987"
}

variable "web_repo_id" {
  type    = string
  default = "646610511"
}

# Renaming eMenu-backend and eMenu-admin to lowercase. GitHub sends the newer, ID-based OIDC
# subject for a repo renamed after 15 Jul 2026, so the roles trust that format under the new
# names too (see local.github_subjects in iam.tf). Repo IDs never change with a rename.
variable "backend_repo_new_name" {
  type    = string
  default = "emenu-backend"
}

variable "backend_repo_id" {
  type    = string
  default = "996728599"
}

variable "admin_repo_new_name" {
  type    = string
  default = "emenu-admin"
}

variable "admin_repo_id" {
  type    = string
  default = "1008691805"
}

# The landing site (emenu-web) runs in prod only. Its S3 bucket and CloudFront
# distribution are created by emenu-web's own Terraform; this is its distribution
# ID (emenu-web: `terraform output cloudfront_distribution_id`).
# Leave it null and no web deploy role is created (dev).
variable "web_distribution_id" {
  description = "CloudFront distribution ID of the landing site. null = no web deploy role."
  type        = string
  default     = null
}
