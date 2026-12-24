---
kind: fix
---
If the database dropped a connection while a sync or another background job was running, the app could stop responding or fail an unrelated request a few minutes later. It now recovers on its own.
