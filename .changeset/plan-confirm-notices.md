---
"@appsolutely-io/waypoint": patch
---

After an accepted Confirm, show a busy notice if this window is finishing another plan, or a stopped-here notice if the free runner has already stopped work on that plan and no unrelated Problem is present. Busy uses `refused` / `active-plan`, replacing the confirmed plan id in `Problem.id` and the problem event's `problemId`. Stopped here uses `stopped` / `plan-stopped-here`. A later accepted Confirm clears either notice before refresh, including timed plans and direct `reply` and `replyOutcome` calls. Starting and joining a run, including `resumePlan` and `runPlan`, keep the notice. The public `problemAction` export returns `refresh` for both exact pairs. The stock Reload conversation button calls `client.refresh()`. Custom `problemText` must match the code and id together first and supply its own action. Hosts, `report` callers, direct reply callers and platform id sources must reserve both ids for these notices.
