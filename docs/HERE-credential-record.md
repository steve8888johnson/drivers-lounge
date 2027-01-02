# Drivers Lounge HERE credential record

Operational record, December 15, 2026. This document records names and scopes only. Credential values stay in the HERE dashboard and Vercel's Secret storage; never commit or share a value.

| Vercel environment | Variable name | Deployment scope |
| --- | --- | --- |
| Production | `HERE_API_KEY` | Drivers Lounge production deployments (`driverslounge.app`). The original secret was left unchanged. |
| Preview | `HERE_API_KEY2` | Only `fix/truck-route-alternate-consensus` (draft PR #16). The existing second secret was moved in place from Production to this scope. The app accepts this alias only when `VERCEL_ENV=preview`. |

Project: [Drivers Lounge environment variables](https://vercel.com/steves-projects-c46af6ff/drivers-lounge/settings/environment-variables). After rotating an individual secret, redeploy only its intended environment and check `/api/truck-route-health` for two configured providers. A health check does not establish route agreement; exercise the consensus endpoint with test inputs before any release. Do not promote the test-branch deployment to production.
