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

This creates or empties the database `trimtab_demo`. It registers one agent per role and creates the user `admin`, printing the password once; approval notifications for that user go to `admin@trimtab.test`. It moves old audit anchors aside, and clones the demo repository into `data/demo/workspaces`. On later resets it closes the agents' pull requests and deletes their `agent/*` branches. Add `-- --main` to also force the repository's `main` back to the `demo-start` tag, so the same request can be built again.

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
$env:TRIMTAB_CLAUDE_COMMAND_ARGS = "$PWDagentsdrillslooping-agent.ts"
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
