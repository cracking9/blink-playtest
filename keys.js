// Blink's keys, touch buttons and page addresses: one table, read by the page (key-cap words), the server
// (GET /api/actions) and the README's "Keys" section. Data only; game.js does what it says.
// Modelled on Higher Ground's level picker and keys (Peter, 12 Dec 2026: "could we use the same level selection
// system (and keyboard shortcuts) as Higher Ground?"). `hg` is what the same key does in Higher Ground.
(function (root) {
  'use strict';
  const BLINK_KEYS = {
    // The cards (ui.menu in game.js). The page opens on the floor card of the furthest open floor.
    cards: {
      play: 'Playing a floor.',
      intro: 'The floor card: "Floor N", its coins, the floors strip. The page opens on it (the furthest open floor, or #level=N).',
      pause: 'The menu (paused): the picked floor, its coins, the floors strip, Settings.',
      confirm: 'The Restart? card.',
      win: 'The Gold! card: coins won, the picked floor, the floors strip, coins in all.',
      lose: 'The Out of lives card: the picked floor, the floors strip.',
      reset: 'The reset arrow (top right of the floor card and the menu) is chosen.',
      settings: 'Settings.',
    },
    // [cards, keys, what it does in Blink, the Higher Ground key, what it does in Higher Ground]
    keys: [
      ['play', ['ArrowLeft', 'KeyA'], 'Walk left.', 'Left / A', 'Walk left.'],
      ['play', ['ArrowRight', 'KeyD'], 'Walk right.', 'Right / D', 'Walk right.'],
      ['play', ['ArrowUp', 'KeyW', 'Space'], 'Jump.', 'Up / W / Space', 'Jump.'],
      ['play', ['ArrowDown', 'KeyS'], 'Nothing (Blink has no pick-up).', 'Down / S', 'Pick up or put down under her feet.'],
      ['play', ['KeyE', 'ShiftLeft'], 'Nothing (Blink has no pick-up).', 'E / Shift / any other key', 'Pick up or put down at her side.'],
      ['play', ['KeyR'], 'The Restart? card.', 'R', 'The Restart? card.'],
      ['play', ['Escape', 'KeyP'], 'The menu (pause).', 'Esc', 'The menu (pause).'],
      ['intro', ['ArrowLeft', 'KeyA'], 'The floor card before.', 'Left / A', 'The room card before.'],
      ['intro', ['ArrowRight', 'KeyD'], 'The next open floor\'s card.', 'Right / D', 'The next open room\'s card.'],
      ['intro', ['Space'], 'Play this floor.', 'Space', 'Start this room.'],
      ['intro,pause', ['ArrowDown', 'KeyS'], 'Choose the reset arrow (only when there is progress to lose).', 'Down / S', 'Choose the reset arrow.'],
      ['pause,win,lose', ['ArrowLeft', 'KeyA', 'ArrowRight', 'KeyD'], 'Move the pick among the open floors.', 'Left / Right', 'Move the pick among the open rooms.'],
      ['pause', ['Space'], 'Resume (this floor picked) or Go (another floor picked: it starts afresh).', 'Space', 'Resume, or Go to the picked room.'],
      ['pause,win,lose', ['KeyR'], 'Restart this floor.', 'R', 'Restart this room.'],
      ['pause', ['Escape', 'KeyP'], 'Resume this floor, whatever is picked.', 'Esc', 'Carry on with this room, whatever is picked.'],
      ['win,lose', ['Space'], 'Again (this floor picked) or Go (another floor picked).', 'Space', 'Again, or Go to the picked room.'],
      ['confirm', ['KeyR', 'Space'], 'Yes: restart the floor.', 'R / Space', 'Yes: restart the room.'],
      ['confirm', ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'], 'No: carry on.', 'Any arrow', 'No: carry on.'],
      ['reset', ['Space'], 'Hold 1.5 s: every floor but the first locks again and every coin is gone. Let go early and nothing happens.', 'Space (hold)', 'Hold 1.5 s: wipe all progress.'],
      ['reset', ['ArrowUp', 'ArrowDown', 'KeyR'], 'Leave the reset arrow.', 'Up / Down / R', 'Leave the reset arrow.'],
      ['settings', ['Escape', 'KeyP'], 'Back.', '', '(Higher Ground has no settings.)'],
      ['settings', ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'], 'Move between the buttons.', '', ''],
      ['any', ['KeyM'], 'Sound on or off.', '', '(Higher Ground has no mute key.)'],
    ],
    // Touch and mouse: [where, button, what it does, Higher Ground]
    touch: [
      ['play', '↻ (top right)', 'The Restart? card (same as R).', '↻: the Restart? card.'],
      ['play', '❚❚ (top right)', 'The menu (same as Esc).', '❚❚: the menu.'],
      ['cards', 'A floor in the strip', 'Go to it (the floor card: its card; a second tap on the shown floor plays it).', 'Click a room tile: go to it.'],
      ['cards', '‹ ›', 'Move the pick (same as Left and Right).', '‹ › are drawn only.'],
      ['cards', 'The key buttons (SPACE ..., R ...)', 'The same as the key. On touch they show the word only.', 'Key caps; on touch the button words.'],
      ['intro,pause', 'The reset arrow', 'Hold 1.5 s to wipe progress.', 'Hold the mouse on it.'],
    ],
    // Page addresses that drive the same actions (append to the page URL, e.g. http://127.0.0.1:42850/#level=2).
    urls: [
      ['#level=<n>', 'Open floor n\'s card (any floor, open or not). Space plays it.'],
      ['#level=<n>&play', 'Start floor n at once (no card).'],
      ['#level=<n>&keys=1dR.40uR&to=60&freeze', 'Start floor n and play the keys ([step][d|u][L|R|U], dot-separated) to step `to`; freeze holds the picture.'],
      ['#shot=select', 'The floor card with the floors strip (the level select).'],
      ['#shot=pause', 'The menu (paused), picking among the floors.'],
      ['#shot=confirm', 'The Restart? card.'],
      ['#shot=won', 'The Gold! card for the floor shown (a pretend win: nothing is saved). Add &lives=<1-3>.'],
      ['#shot=lost', 'The Out of lives card (pretend: nothing is saved).'],
      ['#shot=reset', 'The floor card with the reset arrow chosen.'],
      ['#shot=settings', 'Settings.'],
      ['#prog=<coins,coins,...>', 'Save progress: coins for floors 1, 2, ... in order (0 = not won). The floor after the last won one is open, the rest locked.'],
      ['#shot=unlock', 'Save progress: every floor won.'],
      ['#lab=<slug>', 'Play a draft room from rooms/drafts/.'],
      ['#run=<id>', 'Play a stored run back.'],
    ],
    // How a key cap reads on the buttons
    caps: { Space: 'SPACE', KeyR: 'R', ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', Escape: 'ESC' },
    storage: { progress: 'blink.progress: {"<floor id>": coins}. Open floors: every floor up to one past the furthest won.' },
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = BLINK_KEYS;
  else if (root) root.BLINK_KEYS = BLINK_KEYS;
})(typeof window !== 'undefined' ? window : typeof globalThis !== 'undefined' ? globalThis : null);
