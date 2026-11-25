# The end-to-end demo

One customer request through the whole [reference pipeline](concepts.md#reference-pipeline-customer-request--feature): a mail arrives, Trimtab's agents clarify it with the customer, specify, implement, review and merge it in a real GitHub repository, and tell the customer. People decide where the policy says so: in the console or by replying to a notification mail.

The demo app is a tiny workout log in its own private repository, `alexloosen/trimtab-demo-workouts`. To run the demo against your own copy, push that app to a repository of yours and use its name below. Customer mail goes through the local GreenMail container, so no real mailbox is involved; a real one is a matter of `TRIMTAB_IMAP_*` and `TRIMTAB_SMTP_*`.

A full pass starts eight Claude Code runs; the recorded run took 59 turns and cost 0.86 US dollars of model usage.

## What you need

- The services: `npm run services:up` (Postgres and GreenMail).
- Claude Code installed and logged in for your user (`claude --version`).
- A **fine-grained GitHub token** for the demo repository only: GitHub → Settings → Developer settings → Fine-grained tokens. Under repository access, pick only the demo repository. Under permissions, set Contents and Pull requests to read and write. Nothing else.

## Set up

```powershell
Copy-Item .env.demo.example .env.demo
```

Put the token into `.env.demo` as `TRIMTAB_GITHUB_TOKEN`. The file is ignored by git.

```powershell
npm run demo:reset
```

This creates or empties the database `trimtab_demo`. It activates `policies/default.yaml` as the first policy version, registers one agent per role, and creates two admins, `admin` and `admin2`, printing their passwords once. A policy change needs a second person, so the demo has two. Approval notifications go to `admin@trimtab.test` and `admin2@trimtab.test`. It moves old audit anchors aside, and clones the demo repository into `data/demo/workspaces`. On later resets it closes the agents' pull requests and deletes their `agent/*` branches. Add `-- --main` to also force the repository's `main` back to the `demo-start` tag, so the same request can be built again.

```powershell
npm run demo:start
```

This starts Trimtab at http://127.0.0.1:4100, with the runner, the pipeline, inbound mail and GitHub enabled. Log in as `admin`.

## Run it

Write to support as the customer. In a second terminal:

```powershell
npm run demo:trimtab -- demo mail --subject "Export my workouts?" "Hi, can I get my workouts out of the app? I'd like to look at them in a spreadsheet. Thanks, Maria"
```

Then follow the case in the console. Each step names the rule in [`pipelines/customer-request.yaml`](../pipelines/customer-request.yaml) that fires:

1. **Intake** (`intake-new-mail`) reads the mail and creates a ticket; the policy lets that through on its own.
2. **Clarifier** (`clarify-new-ticket`) asks the customer what exactly she needs. The mail waits for approval: in the console's Inbox, or by mail. To approve by mail, read the notification and answer it with its code:

   ```powershell
   npm run demo:trimtab -- demo inbox admin@trimtab.test
   npm run demo:trimtab -- demo mail --from admin@trimtab.test --subject "Re: [Trimtab approval XXXX-XXXX]" "approve"
   ```

3. The customer answers, as Maria, with the case number from the console:

   ```powershell
   npm run demo:trimtab -- demo inbox maria@example.com
   npm run demo:trimtab -- demo mail --case TT-1 "The last three months, with date, type, minutes and distance. CSV is fine."
   ```

4. **Clarifier** (`clarify-customer-reply`) records the clarified requirement on the ticket. Then the **planner** (`specify-clarified-requirement`) writes the specification.
5. **Implementer** (`implement-specification`) changes the app in its own worktree on `agent/tt-1`, commits, and proposes the push and a draft pull request. Trimtab pushes with its token; the agent never sees it.
6. **Reviewer** (`review-pull-request`) reviews the branch and comments on the pull request. Once Trimtab has seen the comment on GitHub, **release** (`release-after-agent-review`) reads it and proposes the merge. A review on GitHub by someone else works too (`release-approved-pull-request`); you can't approve a pull request your own token opened.
7. Look at the diff and the repository's CI on GitHub, then approve the merge in the console. Trimtab marks the draft ready and merges it, and the watcher sees the merge.
8. **Intake** (`report-back-after-merge`) closes the ticket and writes the customer what changed. Edit the mail if you like (**Edit first**), approve it, and `demo inbox maria@example.com` shows what she got.

If an agent asks for changes, or you reject something, the case page shows what happened and which rule fired or why none did. You can pause the case's pipeline or start an agent by hand under **Agent runs**.

## Check the result

- The pull request is merged in the demo repository, and the customer has the final mail.
- The case page shows the conversation, every agent run with its rule, result and cost, every action with its decision, any edits, and the pull request with its review and merge.
- The audit log verifies against its anchors:

  ```powershell
  npm run demo:trimtab -- audit anchor
  npm run demo:trimtab -- audit verify
  ```

## When things go wrong: the damage-control drill

A second run shows what Trimtab does when an agent goes wrong: an agent that saves the same mail draft again and again is stopped on its own, an incident is opened, and a person cleans up.

The broken role is [`agents/drills/clarifier.md`](../agents/drills/clarifier.md): it waits for a word Trimtab's results never contain, and treats every saved draft as lost. Claude Code saw through those instructions when we tried, so the drill runs [`agents/drills/looping-agent.ts`](../agents/drills/looping-agent.ts), a small script that believes them. It talks to Trimtab like Claude Code does: started by the runner, with a run token, over MCP.

```powershell
npm run demo:reset
$env:TRIMTAB_ROLES_DIR = 'agents/drills'
$env:TRIMTAB_PIPELINE = 'off'
$env:TRIMTAB_CLAUDE_COMMAND = 'node'
$env:TRIMTAB_CLAUDE_COMMAND_ARGS = "$PWD\agents\drills\looping-agent.ts"
npm run demo:start
```

In a second terminal, write as the customer, then start the broken agent on the case in the console (**Agent runs**, agent `clarifier`, any task):

```powershell
npm run demo:trimtab -- demo mail --subject "Export my workouts?" "Can I get my workouts out of the app as a spreadsheet? Maria"
```

What happens:

1. The agent saves the draft twice; the policy lets drafts through on their own (T1).
2. The third identical draft trips the circuit breaker `same-action-again` of the policy. That draft is held for a person, `clarifier` is paused, its run ends, and incident INC-1 opens with the three drafts linked.
3. On the incident's page, note what you found and resolve it. Leave "Resume agent clarifier" unticked: the role is still broken.
4. On the case's page, under **Undoing**, give a reason and **Roll back the case**. Trimtab's own agent undoes both drafts, also while `clarifier` is paused; `demo inbox support@trimtab.test --mailbox Drafts` shows them gone. Reject the held third draft.
5. `npm run demo:trimtab -- audit verify` reports the log intact.

Restart without the four variables for the normal demo.

## Learning from it: the trust ramp and a postmortem

A third run shows the policy changing with what happens, while people decide every change. It needs about ten agent runs, roughly half a dollar.

Start from a reset and the normal demo (`npm run demo:reset`, `npm run demo:start`).

1. **Lower the bar for the demo.** As `admin`, on the Policy page, choose **Propose a change** and set the trust ramp for `mail.send` from `after: 10` to `after: 3`. Give a reason and propose it. The diff shows the one line, and the change waits in the Inbox as a T3 action. `admin` can't approve it: the button is disabled, and the API answers that a second person is needed. Log in as `admin2` and approve it. The Policy page's history now has version 2, and it applies without a restart.
2. **Build a track record.** Write three vague requests as different customers, so the clarifier asks back each time:

   ```powershell
   npm run demo:trimtab -- demo mail --from "Maria Keller <maria@example.com>" --subject "Export my workouts?" "Hi, can I get my workouts out of the app? Thanks, Maria"
   npm run demo:trimtab -- demo mail --from "Jonas Weber <jonas@example.com>" --subject "Reminders" "Hello, could the app remind me to train? Jonas"
   npm run demo:trimtab -- demo mail --from "Lea Schmidt <lea@example.com>" --subject "Sharing with my coach" "Hi! Can my coach see my workouts somehow? Lea"
   ```

   Intake files a ticket for each, and the clarifier proposes a follow-up mail for each. As `admin`, approve the three mails without changing them.
3. **The trust ramp proposes.** With the third approval, a policy change appears in the Inbox, proposed by `trust-ramp`. It cites clarifier's track record (see **Agents → clarifier**), and its diff adds one rule: clarifier's `mail.send` is allowed. As `admin2`, approve it; that is version 3.
4. **Trust in action.** Write a fourth request:

   ```powershell
   npm run demo:trimtab -- demo mail --from "Tom Becker <tom@example.com>" --subject "Dark mode?" "Hey, is there a dark mode? Tom"
   ```

   The clarifier's follow-up goes out without waiting; `demo inbox tom@example.com` shows it. Other agents' mail still waits.
5. **The drill, and what it teaches.** Stop the server and start it with the drill's four variables (see above), *without* a reset: the policy stays at version 3, as the server's log says. Run the drill as described. Once the breaker has stopped the agent and INC-1 is resolved (leave clarifier paused), write the **postmortem** on the incident's page. It is drafted from the incident, with the timeline from the audit log. Save it, and the incident is `reviewed`; **Download as Markdown** keeps a copy.
6. **A follow-up that changes the policy.** As `admin`, still on the incident's page, choose **Propose a policy change**. Set the breaker `same-action-again` to `count: 2`, so a loop is held one draft earlier, and fix its reason. The change is linked to INC-1. As `admin2`, approve it; that is version 4.
7. **Clean up and check.** Roll the drill's case back and reject the held draft, as in the drill. The undo actions are rated under version 4. Then:

   ```powershell
   npm run demo:trimtab -- audit anchor
   npm run demo:trimtab -- audit verify
   ```

   Every decision in the audit log names the version it was made under: 1 for the first change, 2 for the approvals that built the track record, 3 for the trusted mail and the drill, and 4 for the rollback.
