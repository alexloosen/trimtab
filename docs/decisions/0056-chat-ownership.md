# 0056 · Verify the owner of each approval account

Accepted, 2026-12-14

## Context

A signed Slack or Teams decision identifies a sender. Entering that sender's ID as contact information allowed a Trimtab user to claim someone else's decisions. Prior claims have no evidence of control. The company trial also needs a stable MFA identity independent of email or display name.

## Decision

Use the [deployment identity gateway](../pilot-runbook.md#identity-and-offboarding) as Trimtab's sole sign-in provider for the trial. It verifies upstream MFA and signs a short-lived, single-use assertion. The installation binds each stable subject to an existing tenant account. Trimtab enforces account status, role and repository grants. Gateway and restricted project installations keep decisions in the console.

For installations that opt into interactive chat, require a challenge from an active session, one signed response from the chat account, then explicit confirmation of the displayed sender in that same session. Bind proof to the tenant, user, session and channel. Store only a hash of the random code and expire it after five minutes. Changing contact preferences cannot grant decision authority.

Use new unique verified columns in migration 047. Leave old claims inert. Serialize confirmation and revocation on the user row. Check active approver status and the verified sender again in the decision transaction. Disabling an account clears its verified links and deletes its sessions, including pending challenges.

## Consequences

People must link again after upgrade. Either the account owner or an administrator can revoke a link. Administrators cannot establish one for someone else. The operator must trust the Teams relay to derive identity from the authenticated provider and use a separate signing secret for each tenant. Changing provider workspaces requires revoking previous links. Qualify the upstream identity provider and gateway in the authorized environment before any company trial.
