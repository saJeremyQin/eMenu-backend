environment = "prod"
account_id  = "471112659065"
admin_url   = "https://admin.emenu.au"

# Send from our own domain. emenu.au is verified in prod SES (Easy DKIM, custom MAIL FROM
# support.emenu.au) and the prod account has had SES production access since 9 Dec 2026.
cognito_email = {
  from         = "eMenu <noreply@emenu.au>"
  ses_identity = "emenu.au"
}

invite_from_email = "noreply@emenu.au"
