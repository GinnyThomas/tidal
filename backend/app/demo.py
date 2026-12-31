# app/demo.py
#
# Purpose: Identifies the public demo account ("Try Demo" on the login page).
#
# Its login is public, so anything that would break the account for other
# visitors (such as changing its password) must be blocked for this email.
# Keep in step with frontend/src/lib/demo.ts.

DEMO_EMAIL = "demo@tidal.app"
