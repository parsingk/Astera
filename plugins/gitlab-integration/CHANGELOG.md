# Changelog

## 0.1.1

The rail button shows a merge icon instead of the puzzle, on an Astera that draws plugin rail icons; an older one keeps the puzzle.

## 0.1.0

First release (Astera 1.5.7). Connect gitlab.com or a GitLab of your own through Astera's broker, with the token a secret
Astera fills in. Watch a project for issues with a label: new ones become proposals in the project's panel and the status
bar, never twice, and Make a job opens Astera's window for making a job from one. GitLab issues are a job source in the
Jobs view. `plugin:@astera-app/gitlab-integration` is a completion check on the pipeline GitLab ran for the Task's HEAD:
passed or failed (with the failed jobs), waiting while it runs, unknown for a commit not on GitLab, no pipeline in 10
minutes, or a canceled, skipped or manual one. The panel shows the branch's merge request and the latest pipelines. Agents
read issues, merge requests, pipelines and job logs through connections with Allow AI agents on, and open or comment on a
merge request only after your Send on the panel's card.
