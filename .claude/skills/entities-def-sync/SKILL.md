---
name: entities-def-sync
description: Use when an entity a mapper can place is added, renamed or removed, when its spawnflags, keys, defaults or size change, or when asked to update a game's entities.def for the map editor. The file is made from the QUAKED comments above the entity classes; a script writes it and checks what it can, the texts need a look at the code.
---

# Syncing entities.def

Map editors read `data/<mod>/entities.def`. It is generated: `scripts/sync-entities-def.mts` collects
the `QUAKED` comments of what the game registers, the mod's own first and those of `id1` for the rest.
Never edit the file by hand, change the comment above the class.

## Fast path

1. **Correct or add the comment** above the entity class, as the first line of its JSDoc:
   ```ts
   /**
    * QUAKED prop_example (0.5 0.5 0.5) (-8 -8 -8) (8 8 8) START_OFF x LOUD
    * What it does, in a sentence or two.
    * START_OFF: what the flag does.
    *
    * "speed" what the key does, its unit and its default
    */
   ```
   Brush entities have `?` instead of the two corners. The first flag is bit 0, `x` stands for a bit
   without a use, and there are eight at the most. A key with a fixed set of values lists them as `0) medieval`.
2. **Compare the text with the code**, see below. The script cannot do that.
3. **Write the file**, and fix what it reports (it writes nothing as long as there is an error):
   ```bash
   node --import tsx scripts/sync-entities-def.mts <mod>          # add --check to only compare
   ```
4. **Go through its two lists.** "No QUAKED comment" is right for projectiles, helpers and whatever else
   only exists at runtime; anything a mapper can place needs a comment. "In maps, but not registered" is
   a typo in the map or an entity that is gone: tell the developer, don't change the map.
5. **After a change in `id1`**, also run it with `id1 --check`: a comment that the mod replaces is not
   compared with its class otherwise. `data/id1/` may have no `entities.def`; then "out of date" is all it should say.
6. Look at `git diff` of the file (`data/<mod>` can be a repo of its own) and run ESLint on the changed classes.

## What to compare with the code

- **Flags**: every bit read from `spawnflags`, also by a base class, at its position. A flag that nothing reads is `x`.
- **Keys**: what the class and its base classes read from the map, with the default that is really
  applied. A default is often set in the constructor or in `spawn()` with `||=`, so 0 may not mean "none".
- **Size**: the script compares `_size` of a class (monsters). For the rest look for `setSize` and `setModel`:
  items start at their corner, `(0 0 0) (32 32 32)`, and are not centered.
- **Numbers in the text**: damage, healing, durations and limits. A mod may change them; then it needs a comment of its own.

If the code looks wrong and the comment right, leave the game logic alone, describe what the code does, and tell the developer.

## What this skill does NOT do

- Does not list what only the map compiler knows (`func_detail*`, `func_group`): the game does not register it.
- Does not commit. The comments belong to the game's repo, the file to that of the data (`submodule-aware-commit`).
