# Issue tracker: GitHub

Issues, PRDs and tickets for this repo live as GitHub issues in `murtazatiz/Oshi`. Chosen by the owner on 2026-12-01. The Linear workspace has nothing for Oshi, so don't file there.

## Conventions

In cloud sessions only `gh api` (REST) works. `gh issue …` porcelain and GraphQL are refused, so the commands below use REST.

- **Create an issue**: `gh api repos/murtazatiz/Oshi/issues -f title="..." -F body=@body.md` (write a multi-line body to a file first).
- **Read an issue**: `gh api repos/murtazatiz/Oshi/issues/<n>`, plus `gh api repos/murtazatiz/Oshi/issues/<n>/comments` for the discussion.
- **List issues**: `gh api "repos/murtazatiz/Oshi/issues?state=open&per_page=100&page=1"`. Items with a `pull_request` key are PRs, so skip them.
- **Sub-issue of a parent**: `gh api --method POST repos/murtazatiz/Oshi/issues/<parent>/sub_issues -F sub_issue_id=<child-db-id>`, where `<child-db-id>` is `gh api repos/murtazatiz/Oshi/issues/<child> --jq .id` (the database id, not the `#number`). Also put `Part of #<parent>` at the top of the child body.
- **Blocking**: `gh api --method POST repos/murtazatiz/Oshi/issues/<child>/dependencies/blocked_by -F issue_id=<blocker-db-id>`. If that fails, put a `Blocked by: #<n>, #<n>` line at the top of the child body. A ticket is startable when every blocker is closed.
- **Comment**: `gh api repos/murtazatiz/Oshi/issues/<n>/comments -f body="..."`
- **Labels**: `gh api repos/murtazatiz/Oshi/issues/<n>/labels -f "labels[]=..."` to add, `gh api -X DELETE repos/murtazatiz/Oshi/issues/<n>/labels/<name>` to remove.
- **Close**: comment with the explanation first, then `gh api -X PATCH repos/murtazatiz/Oshi/issues/<n> -f state=closed`.

Agents end every issue body and comment with the footer their session rules require.

**PRs as a request surface: no.** The owner works directly on `main` without pull requests.

## When a skill says "publish to the issue tracker"

Create a GitHub issue as above.

## When a skill says "fetch the relevant ticket"

Read it as in **Read an issue** above.
