
// enable use_lockfile to avoid state file being applied at the same tim
terraform {
  required_version = ">= 1.17" # same as CI (terraform_version in the workflow); S3 native locking needs >= 1.10

  # Same constraint in infra/bootstrap and eMenu-admin; .terraform.lock.hcl pins 6.73.0.
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.73"
    }
    time = {
      source  = "hashicorp/time"
      version = "~> 0.14"
    }
  }

  # Partial config: bucket and key come from backend-<env>.hcl
  #   terraform init -backend-config=backend-dev.hcl
  backend "s3" {}
}

// set region to the value specified in var.aws_region
provider "aws" {
  region = var.aws_region

  # Refuse to run against the wrong account (e.g. dev.tfvars with prod credentials).
  allowed_account_ids = [var.account_id]
}
