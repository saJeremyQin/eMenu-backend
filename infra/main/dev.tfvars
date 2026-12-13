environment = "dev"
account_id  = "205930647566"
admin_url   = "http://localhost:5173"

# CORS for the presigned-URL function and image buckets: the local dev server only.
# The dev admin ALB is not listed: its DNS name changes every time dev admin is turned on, and the
# Lambda function URL accepts no subdomain wildcards. To test uploads there, add that day's ALB origin.
cors_allowed_origins = ["http://localhost:5173"]

# Send from our own domain: emenu.au has DKIM and a custom MAIL FROM in SES, so mail passes
# SPF/DKIM/DMARC. (A hotmail.com sender via SES fails them and gets filtered as spam.)
cognito_email = {
  from         = "eMenu <noreply@emenu.au>"
  ses_identity = "emenu.au"
}

invite_from_email = "noreply@emenu.au"
