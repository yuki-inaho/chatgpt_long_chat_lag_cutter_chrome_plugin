# ChatGPT Long Chat Lag Cutter

Chrome extension (Manifest V3) that applies DOM virtualization to long ChatGPT conversations to reduce browser lag.

## How it works

Only the most recent N turns are kept in the DOM. Older turns are detached and replaced with a height-preserving spacer. A fixed panel provides controls to load previous turns or render all.

## Install

1. Open `chrome://extensions/`
2. Enable "Developer mode"
3. Load this directory

## Settings

Available via the extension popup icon.

| Setting | Default | Description |
|---|---|---|
| Enabled | true | Toggle virtualization on/off |
| Keep Last Turns | 5 | Number of recent turns to keep in DOM |
| Step Turns | 5 | Turns to load per "Load Previous" click |
| Debug Mode | false | Enable console logging with `[CV]` prefix |

Note: An internal parameter `pinTailTurns` (fixed at 4) is added to Keep Last Turns to maintain streaming stability. The actual number of rendered turns is `keepLastTurns + pinTailTurns`. For example, with the default Keep Last Turns = 5, initially 9 turns are rendered (5 + 4).

