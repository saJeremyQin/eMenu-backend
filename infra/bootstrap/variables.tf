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

# The landing site (emenu-web) runs in prod only. Its S3 bucket and CloudFront
# distribution are created by emenu-web's own Terraform; this is its distribution
# ID (emenu-web: `terraform output cloudfront_distribution_id`).
# Leave it null and no web deploy role is created (dev).
variable "web_distribution_id" {
  description = "CloudFront distribution ID of the landing site. null = no web deploy role."
  type        = string
  default     = null
}
