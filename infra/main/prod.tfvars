environment = "prod"
account_id  = "471112659065"
admin_url   = "https://admin.emenu.au"

# CORS for the presigned-URL function and image buckets.
# localhost:5173 is only for testing against prod (npx vite --mode prod) while prod admin is off.
# TODO launch day: remove it, leaving only https://admin.emenu.au.
cors_allowed_origins = [
  "https://admin.emenu.au",
  "http://localhost:5173",
]

# Send from our own domain. emenu.au is verified in prod SES (Easy DKIM, custom MAIL FROM
# support.emenu.au) and the prod account has had SES production access since 9 Dec 2026.
cognito_email = {
  from         = "eMenu <noreply@emenu.au>"
  ses_identity = "emenu.au"
}

invite_from_email = "noreply@emenu.au"
