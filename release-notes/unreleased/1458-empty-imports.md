---
kind: fix
---
A file with only a header row now imports as an entity with no records, and an empty file is refused by name. A region drawn over only its header warns that later rows won't be read. A sync of an emptied sheet now removes its old records and says how many.
