variable "environment" {
  description = "dev or prod"
  type        = string

  validation {
    condition     = contains(["dev", "prod"], var.environment)
    error_message = "environment must be dev or prod."
  }
}

variable "account_id" {
  description = "AWS account of this environment. The provider refuses any other account."
  type        = string
}

variable "aws_region" {
  type    = string
  default = "ap-southeast-2"
}

variable "admin_url" {
  description = "Base URL of the admin site: Cognito callback/logout URLs and waiter invite links"
  type        = string
}

variable "cors_allowed_origins" {
  description = <<-EOT
    Browser origins allowed to call the presigned-URL function URL and to upload to / read from
    the image buckets (CORS). Native apps send no Origin and are not affected.
    Exact origins only (scheme://host[:port]), no "*" anywhere: the Lambda function URL
    rejects subdomain wildcards, and "*" would allow any site.
  EOT
  type        = list(string)

  validation {
    condition     = length(var.cors_allowed_origins) > 0 && alltrue([for o in var.cors_allowed_origins : !strcontains(o, "*")])
    error_message = "cors_allowed_origins must list exact origins; \"*\" is not allowed anywhere in them."
  }
}

variable "cognito_email" {
  description = <<-EOT
    How Cognito sends verification emails.
    null = Cognito's built-in sender (low daily limit, fine until SES is set up).
    Otherwise send through this account's SES: `from` address and the verified SES `ses_identity`
    (an email address or a domain such as emenu.au).
  EOT
  type = object({
    from         = string
    ses_identity = string
  })
  default = null
}

variable "invite_from_email" {
  description = "Sender of waiter invite emails (must be verified in this account's SES)"
  type        = string
}
