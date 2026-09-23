# Ultimate List Maker

A single-file list builder for assigning people to lists. Load a roster from
Excel, filter on whatever columns that roster already has, then drag people
into lists on a kanban-style board. Unassigned people are always visible in the
first column, so it is obvious at a glance who still needs placing.

**The whole app is one file: `dist/UltimateListMaker.html`.** Download it and
double-click. No install, no npm, no build step, no server, no internet
connection, no dependencies of any kind — including for reading `.xlsx`.
Nothing leaves your computer.

![The board](docs/repo-board.png)

Built for a volunteer coordinator who was sorting a few dozen people into teams
by hand each term. It works just as well for shifts, small groups, tables at an
event, or anything else that is "these people, into those groups".

---

## For whoever is using it

### Getting people in

- The **People** tab ends with an empty row laid out like the rows above it —
  a box per column, plus a list to drop them into. Fill in as much as you know,
  Tab between the boxes, and press Enter. Only the name is required. The row
  clears and focus returns to the name box, so a whole group can be typed in
  one after another without reaching for the mouse; the list you picked is kept
  for the next person. Escape clears the row.
- **Import** → drop in a `.xlsx` or `.csv`, or paste cells straight from Excel.
- Pick which row is the header, match each column to a field, and choose which
  column holds the person's name.
- If the roster splits the name over **First Name / Last Name** columns, the
  wizard spots it and joins them for the card title. Both original columns are
  still imported, so you can still sort or filter by surname.
- Every column you keep becomes a filter automatically.
- Re-importing later can match on a column (e.g. Name or Email) and either skip
  people who are already there or update them.

### Building lists

- On an empty board, **+ List** opens a setup dialog: name several lists at
  once with their capacities, rather than one prompt at a time. Once lists
  exist, **+ List** is a single quick prompt again (the fuller dialog is still
  in the ⋮ menu as *Add several lists*).
- That dialog can start from **a column in your roster** — "One list per
  Fellowship" builds a list for each value it finds — or from a **saved set**.
  Tick *Save these as a set I can reuse* and the arrangement is remembered for
  next time, across every workspace.
- Drag cards from Unassigned into a list.
- Reorder lists by dragging a list's header sideways; a coloured edge shows
  where it will land. (Renaming still works — the name box is not a handle.)
- Drag a card between lists, or drop it back on Unassigned to un-place someone.
- Collapse a list (the arrow by its name) to get it out of the way — it becomes
  a narrow tab sized to its name. You can still drag people onto that tab and
  they're added to the end; since you can't see that happen, it's confirmed
  with a message. Expand it again to rename it.
- Tick several cards and use the bar at the bottom to move them all at once.
- Right-click any card for move / edit / delete.
- A list can be given a **capacity** — the count turns red when it is over.

### Filling lists

**Fill** in the toolbar does the whole board in one pass. It shows every list
with its current count and capacity, lets you type capacities right there, and
previews how many will land where before you commit — "24 of 48 will be placed
— 24 left over". You choose whether to draw from Unassigned only or reshuffle
everyone, keep the current order or shuffle, and where any leftovers go
(**"put the rest in ___"**). One button places the lot, and `Ctrl+Z` undoes all
of it.

For one list at a time, **Auto-fill…** at the bottom of a list (or its ⋮ menu)
does the same job for that list alone. You choose:

- **Take people from** — unassigned only, or anyone not already in this list.
- **How many** — fill up to the list's capacity, all of them, or at most *n*.
- **Order** — keep the current order, or shuffle, which is the quick way to
  split a group up fairly.

It only ever considers people matching your current search and field filters,
and it tells you how many that is before you commit. `Ctrl+Z` undoes the whole
fill in one go.

### Starting over

**Reset** in the toolbar clears the board without touching anyone's record. It
offers two choices: send everyone back to Unassigned and keep the lists, or
clear the lists as well. Nobody is ever deleted either way, and `Ctrl+Z` undoes
it. (To remove people and fields too, that's *Start over* in the ⋮ menu.)

### How much each card shows

**Cards** in the toolbar controls card detail — most of the time the name alone
is enough. Subtitle and chips toggle independently, with *Name only* and *Show
everything* as one-click shortcuts. Hiding them doesn't forget which fields
you'd picked, and *Choose which fields…* opens the field settings.

### Finding the right people

- The search box looks across every field at once.
- **Filters** gives you a control per field: tick-boxes for columns with a
  handful of values, a min/max for numbers, a contains-box for free text.
- People who don't match are hidden outright, on the board and in the People
  tab alike. Each column's count switches to "4 of 10" so it stays obvious that
  more are there — hover it to see a list's capacity while filtering.

### Getting results out

**Export** offers:

| | |
|---|---|
| Assignments (Excel / CSV) | one row per person, with the list they're in |
| One sheet per list (Excel) | a separate tab per list — good for handing out |
| Bulleted list per group (text) | each list name followed by its people, ready to paste into an email |
| Print / save as PDF | prints each list as a clean block |
| Save workspace file | a `.json` backup of everything |
| Open workspace file | restore a backup, or load one sent by someone else |

### Working on more than one roster

A **workspace** is one roster with its lists. You can keep several — a
different programme, a different year — and switch between them from the
button at the top right. It shows the current workspace's storage and, when
there is more than one, a `2/3`-style position. Clicking it opens the list:
pick one to switch straight to it.

**New workspace…** asks what to start it with, so the usual case — the same
roster again for a new term — doesn't mean importing everybody a second time:

| Start with | You get |
|---|---|
| Nothing | an empty workspace |
| The same people | the whole roster, no lists yet |
| The same people and lists | the roster and the lists, nobody placed yet |
| A full copy | everything as it is now, placements included |

It defaults to *the same people and lists* when both exist. Whatever you pick,
the new workspace is entirely its own — editing it never touches the one you
copied from, and it never writes to that workspace's file.

The same menu also offers **Open a workspace file…**, **Duplicate this
workspace** and **Delete this workspace…**. Switching always saves what you
were doing first, so nothing is lost mid-edit, and each workspace keeps its own
undo history.

Rename the one you're on by typing over its name in the top-left.

### Where the data lives

**Your work saves itself as you go.** There's nothing to press, and no badge
nagging you about it — if a save is ever slow you'll see "Saving…", and if one
ever fails you'll get a clear warning. That's the only time saving asks for
your attention.

The workspace button's menu says where that is, and lets you change it. There
are two modes, and each workspace chooses independently.

**In this browser** (the default). Works everywhere, nothing to set up. But
browsing data being cleared will erase it, and it doesn't follow you to another
computer. Note that every copy of the HTML file shares the same storage —
browsers key local-file storage to "local file" rather than to a particular
path — so opening a second copy shows the same set of workspaces.

**Saved to a file** (recommended — Chrome or Edge). Click the storage button →
*Save to a file instead…*, pick a name, and from then on every change writes
straight to that `.json`. This is better in every way that matters:

- Clearing browsing data no longer touches it.
- **Put it in your Google Drive folder** and you get sync, version history, and
  an easy way to hand a copy to someone else — all for free.
- Separate rosters are simply separate files. *Open a workspace file…* switches
  between them.

One quirk to expect: when you restart the browser, Chrome forgets the
permission for security reasons. The storage button turns red and says
*(disconnected)* — click it once and you're back. Your work is still being
saved in the browser in the meantime, so nothing is lost either way.

Whichever mode you're in, a copy is always kept in browser storage as a safety
net, and *Download a copy…* gives you a dated snapshot any time.

### Browser support

Chrome, Edge, Firefox, or Safari 16.4+. Reading `.xlsx` uses a modern browser
feature for unzipping; if yours is too old the app will say so and you can save
the sheet as `.csv` instead. Old `.xls` files aren't supported — re-save them as
`.xlsx` or `.csv` from Excel.

### Themes

The moon button in the header offers **Light**, **Dark** and **Panther** — a
near-black theme with vibranium purple and silver. Your choice is remembered
per browser, separately from your workspaces. Printing always comes out black
on white whichever theme is on screen.

![The Panther theme](docs/repo-panther.png)

### Keyboard

`Ctrl+F` search · `Ctrl+Z` / `Ctrl+Shift+Z` undo & redo · `Ctrl+I` import ·
`Ctrl+P` print · `Esc` close / clear selection · `Space` tick the focused card.

Undo covers the last 30 actions, including accidental drags and deletions.

---

## For whoever maintains it

The single file is generated — **edit `src/`, never `dist/`**.

```powershell
.\build.ps1
```

Concatenates `src/*` into `dist/UltimateListMaker.html` (~195 KB). Pure string
substitution into the `/*{{STYLES}}*/` and `/*{{SCRIPT}}*/` placeholders in
`src/index.html`; no build tooling or dependencies.

### Source layout

| File | Contents |
|---|---|
| `src/xlsx.js` | ZIP + XLSX reading and writing, CSV/TSV parsing |
| `src/store.js` | State, persistence, undo history, filtering |
| `src/storage.js` | Workspace index, saving, optional file linking |
| `src/ui.core.js` | DOM helpers, menus, modals, toasts |
| `src/ui.filters.js` | Filter panel and active-filter chips |
| `src/ui.board.js` | Board, cards, drag & drop, selection |
| `src/ui.people.js` | People table, person drawer, field manager |
| `src/ui.setup.js` | Bulk list setup, saved list sets, fill-every-list |
| `src/ui.import.js` | Import wizard |
| `src/app.js` | Bootstrap, exports, keyboard shortcuts |

There is no framework and no dependency of any kind. Reading `.xlsx` works by
parsing the ZIP central directory by hand and inflating entries with the
browser's native `DecompressionStream`, then reading the sheet XML with
`DOMParser`. Writing `.xlsx` emits STORED (uncompressed) ZIP entries, which
Excel accepts and which avoids needing a deflate implementation.

### Tests

```powershell
.\test.ps1
```

38 unit tests in headless Chrome (`test/logic.html`) — spreadsheet parsing,
date conversion, filtering, assignment ordering, undo, migration.

```powershell
node test/integration.mjs
```

120 end-to-end checks driving the **built** file over the DevTools protocol —
rendering, a real `.xlsx` round trip through the import wizard, filters, the
drawer, export, and the save/reload cycle. Fails on any console error.

```powershell
node test/perf.mjs
```

Timings against a deliberately large roster (2000 people, 8 lists).

```powershell
node test/repro-drawer.mjs
node test/repro-moveto.mjs
```

Standing reproductions for two bugs that the ordinary tests structurally could
not catch — a panel that reported itself hidden while still on screen, and a
menu opened from a menu that swallowed its own clicks. Both drive real mouse
input and print a plain verdict.

### Notes for future changes

- A person belongs to **at most one list**. That constraint is what makes
  "who is unassigned" answerable, and a lot of the UI leans on it.
- `Filters` state is deliberately *not* persisted — reopening always starts
  with the full roster visible.
- Board columns render at most `COLUMN_PAGE` (80) cards with a "show more"
  button. Card creation dominates render time; this cap is what keeps a large
  roster responsive.
- `commit(fn)` is the only way state should change — it snapshots for undo,
  saves, and re-renders.
- Saved list sets live in `ulm.listsets.v1`, deliberately **outside** the
  workspace index — the point of them is reuse across workspaces.
- Saving is intentionally near-silent: `setSaveState` shows nothing on success,
  "Saving…" only after 800ms, and a loud message on failure. Testers read a
  permanent "Saved" badge as something demanding action. Don't reintroduce one.
- Storage layout: `ulm.index.v1` lists the workspaces and which is current;
  each one's data is `ulm.ws.<id>`; a file-backed workspace also has its
  `FileSystemFileHandle` in IndexedDB under `handle:<id>`. The pre-workspaces
  key `ulm.workspace.v1` is migrated into the index on first load and left
  alone thereafter.
- `switchWorkspace` must `flushSave()` before changing `currentId`, or the
  debounced save lands in the workspace you just moved to. It also resets undo
  history, selection and filters — none of those mean anything across
  workspaces.
- `openPopupMenu`'s outside-click listener is stored in `menuDismiss` and torn
  down by `closeMenu`. A listener that outlives its own menu will close the
  *next* menu on mousedown, before the click can land — which silently broke
  every menu-opened-from-a-menu ("Move to…", "Choose colour…").
- **`element.click()` cannot test any of that**: it fires a click with no
  mousedown. Tests covering popups, dismissal or dragging must use
  `Input.dispatchMouseEvent` — see the `realClick` / `clickMenuItem` helpers in
  `test/integration.mjs`.
- Themes are pure CSS-variable blocks keyed on `[data-theme]`, listed in
  `THEMES` in `app.js`. A new one must define **every** variable the others do
  — an unset one silently falls back to the `:root` (light) value and looks
  broken. The integration suite checks that, and checks WCAG contrast for text,
  muted text and button labels in every theme.
- `el()` sets `draggable` via `setAttribute`, never as a property:
  `node.draggable = 'false'` assigns a truthy *string* and makes the element
  draggable, which is the opposite of what the caller asked for.
- `commit(fn)` snapshots into a local and only pushes to `History` once `fn`
  reports a real change. Pushing first and popping back on a no-op would
  already have discarded the oldest undo step whenever history sat at its cap.
- `el()` skips **all falsy children**, because children are written as
  `cond && el(...)` throughout — a false `cond` arrives as `0` (from
  `list.length &&`) or `''`, and rendering those printed a literal "0" on every
  card. Assert on an element's whole `textContent`, not just on which child
  elements exist, or that class of bug hides again.
- Panels are shown/hidden with the `hidden` property, which relies on the
  global `[hidden] { display: none !important }` rule near the top of
  `styles.css`. Without the `!important` any author `display` declaration
  (`.drawer { display: flex }`) silently wins and the panel stays on screen
  with `hidden` reading `true`. **Assert on `getComputedStyle(el).display`, not
  on `el.hidden`** — that is exactly how this shipped unnoticed once already.
- File linking uses the File System Access API, which **does** work from a
  `file://` page (verified — see `test/fsa-gesture.mjs`; `file://` is a secure
  context and the handle only needs a user gesture). The handle is kept in
  IndexedDB between sessions, since localStorage can only hold strings.
  `localStorage` is still written on every save as a fallback, so a lost handle
  or revoked permission never costs data.
- The one seam the tests can't reach is `showSaveFilePicker` itself returning a
  handle — an OS dialog can't be automated. Everything downstream of holding a
  handle is covered by a stub in the integration tests; the picker call needs a
  human.
- `shot.mjs` takes screenshots but crops the right ~380px on this machine; see
  the note at the top of that file. Measure `getBoundingClientRect` instead of
  reading pixels when checking layout.
