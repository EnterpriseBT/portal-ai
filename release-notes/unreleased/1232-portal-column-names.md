---
kind: fix
---
In portals, the assistant uses each column's exact name instead of guessing it, so charts, maps and queries no longer fail on the first try. Editing records or geocoding a column it doesn't have is refused up front, rather than silently skipped or failed partway.
