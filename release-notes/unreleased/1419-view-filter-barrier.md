---
kind: fix
---
A query over a filtered view no longer fails because of a row the view leaves out. The view's filter now always runs before the query's own conditions.
