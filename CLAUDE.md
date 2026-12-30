# Working on Reggie's Client

## Testing

- Do not run in-game test sessions (the local game server plus browser players, probe scripts, `run.sh`-style harnesses) unless the
  user asks for a test. They take minutes each and use a lot of usage. Check the code by reading it and by syntax checks
  (`./server/tools/rbxcompile/rbxcompile < file.luau`, `node --check file.mjs`), then commit and publish.
