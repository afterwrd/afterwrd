# Random-input tests

`npm run test:fuzz` (about a minute and a quarter; on every push, a second for each part). No browser and no sites.

- `parsers.mjs`: real records, conversations, identities, names, signed calls, groups, invites, events and answers, spoilt at
  random. Nothing forged may be believed, nothing may throw that the code doesn't expect, and nothing may take long.
- `posts.mjs`: posts and comments with good signatures and odd contents, kept and drawn by the real code. No page may fail,
  and nothing may become markup.

A failure prints the line that repeats it, such as `ONLY=friends-post SEED=123 ONCE=1 npm run test:fuzz`. `MS` is how long
each part runs, in milliseconds.
