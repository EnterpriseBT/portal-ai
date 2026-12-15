---
kind: fix
---
When an API limits how many requests a sync can make, the sync now waits for the time the API asks before retrying, instead of retrying at once, and says plainly what happened and what to do next.
