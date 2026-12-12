# @freesail/settings

One settings menu and one gate for every Freesail app in the browser. No framework is needed.

- **The menu** sits on the 2D page. It covers browser permissions, what the agent may sense, the user's XR preferences, the account, and the app's own items.
- **The gate** checks what the app can't work without. It runs before a session starts, and again if a permission is lost during the session.

The headset's `SpatialPermissionsPanel` (`@freesail/assistant-iwsdk`) uses the same words for senses and preferences: `SENSE_LABELS` and `PREFERENCE_LABELS`.

## The gate

The app names what it requires, in the order to ask for it:

- a browser permission: `'microphone'`;
- a sense the agent may use: `'room'`, `'position'`, `'gaze'` or `'view'`.

```ts
import { createGate } from '@freesail/settings';

const gate = createGate({
  requires: ['microphone'],
  appName: 'Harbour',
  senses: freesail.permissionsControl,   // only needed when a sense is required
  ready: { button: 'Enter' },
});

enterButton.onclick = () => gate.enter(() => world.launchXR());
```

`gate.enter(start)` calls `start()` at once if everything required is allowed. Otherwise it shows a short dialog:

- **Not asked yet:** the dialog says what the permission is for, and its button asks for it. For a browser permission that is the browser's own prompt; for a sense, it switches the sense on. Once everything is allowed, a last button starts the session. That needs a new press, because the browser starts XR only from one.
- **Refused or unavailable:** the dialog says what is missing and how to allow it, and the session isn't started.

**Lost during a session.** For example, the microphone gets blocked, or a required sense is switched off in another tab:

1. The app ends the session.
2. The app calls `gate.lost(requirement, state)`, which shows the same message.

`gate.watch(fn)` calls `fn` when a requirement is lost. A service that is only reconnecting, such as a voice relay, isn't a lost permission. That case is the app's to handle.

## The menu

```ts
import { showSettings, settingsTree } from '@freesail/settings';

showSettings({
  container: document.querySelector('#settings')!,
  items: settingsTree({
    requires: ['microphone'],
    senses: freesail.permissionsControl,
    preferences: freesail.preferencesControl,
    top: [{ kind: 'heading', text: 'Account' }, { kind: 'text', text: 'Signed in with your passkey.' }],
    account: [{
      kind: 'action',
      label: 'Delete account',
      confirm: { text: "Delete your account? It can't be undone." },
      working: 'Deleting your account…',
      run: async () => (await deleteAccount()).ok ? location.reload() : 'It could not be deleted. Try again.',
    }],
  }),
});
```

The menu is a button that stays closed until it is opened. Only the button or Escape closes it: a press outside doesn't, because on a headset a drag to scroll the page starts with one.

`settingsTree` builds the usual tree, in this order:

1. The app's `top` items.
2. **User preferences ›**, holding:
   - Permissions: the browser permissions with their state and a button to ask, then the senses as switches;
   - the XR preferences, under the headings Room and Hands;
   - `appPreferences`.
3. The app's other `items`.
4. **Account settings ›**, holding the `account` items.

Anything required shows "(required)". A required sense can be switched on in the menu, but not off.

The tree is plain data, so an app can also build its own. These are the kinds of item:

| `kind` | What it is |
|---|---|
| `heading`, `text` | Words; `muted` text is smaller |
| `level` | A level of its own, opened with "label ›" and left with "‹ Back" |
| `action` | A button. A string returned from `run` shows under the menu. `confirm` asks once more first |
| `switch` | On or off: `get`, `set` and `subscribe`, which keeps the switch in step with changes made elsewhere. `locked` means it can be switched on but not off |
| `permission` | A browser permission: its state, a button to ask for it, and where to change it once blocked |

**Wording.** Every message has a default. An app can replace any of them for a requirement:

```ts
wording: { microphone: { refused: 'Voice is required', purpose: 'Harbour is used by voice…' } }
```

Pass the same `wording` to `createGate` and `settingsTree`, so the gate and the menu say the same thing.

**Look.** Set these CSS custom properties on any parent element: `--fs-settings-bg`, `--fs-settings-fg`, `--fs-settings-muted`, `--fs-settings-raised`, `--fs-settings-primary`, `--fs-settings-negative`, `--fs-settings-note` and `--fs-settings-font`.

## Accounts

The library has no account calls of its own. The app supplies its account items as actions: signing out, deleting an account, and anything else. A Freesail Pro app gets those calls from `@freesail-pro/threads`.
