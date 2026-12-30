# Admin surfaces: 223

Texts live in `packages/modules/projects/i18n/{en,pl}.json`, and in the `core` bundle
(`packages/modules/_i18n/i18n/`) for the shared kit. Existing kit components are used; no new primitive.

## 1. Web address field (PR-1)

- **Definition form**: a checkbox *Web address* with one help line, shown for a text field only. Not
  shown for entity types managed by another module.
- **Values panel**: a read value that is an address is a link with an external-link icon and an
  accessible name saying it opens in a new tab. In edit mode the input stays and the same link is beside
  it while the **stored** value is an address. Other values are plain text. A host with
  characters outside ASCII is followed by the host as the browser reads it (`xn--…`).
- A refused value is explained in the reader's language at the field: a whole address starting with
  `http://` or `https://`.

## 2. Configuration (PR-3, PR-5)

Two more tabs beside *Roles* and *Loss reasons*, on the existing `DictionaryScreen`:

| Screen | Route | Palette action | Weight |
| --- | --- | --- | --- |
| Organization roles | `/projects/settings/organization-roles` | `open-project-organization-roles` | 348 |
| Win reasons | `/projects/settings/win-reasons` | `open-project-win-reasons` | 349 |

Both need `projects:configure` and follow the module's switch. The empty states say what the list is for
and what changes once an entry exists. For win reasons: completing a project will then require one, from
integrations too.

## 3. Organizations of a project (PR-3)

- **Project screen, *Overview***: a section *Organizations*, each by name with its role; a role that is
  archived says so. A writer edits the set in place: add (the existing reach-limited lookup), choose a
  role or none, remove. One *Save* sends the whole set with `configurationVersion`.
- **Notice where an Organization is added** (FR-032), there and on *New project*: administrators who do
  not reach the Organization will not see the project. It names nobody.
- **Refusals**: an Organization with linked records names the reason and keeps the draft; a stale
  version reloads and keeps the draft, as other project edits do.
- **New project**: a role choice beside each chosen Organization, only while an active role exists.
- **Organization's screen, *Projects* section**: the role beside each project.

## 4. Value (PR-4, PR-6)

Shown only while automatic values are on; otherwise every screen is as today.

| Place | Shows |
| --- | --- |
| Project header | the value in effect and its origin: *From orders*, *From a quote*, *Entered by hand*; *Partially agreed* or *Not yet agreed* as on the quote |
| Header, unavailable | *Unavailable* with a hint, different from *No value* |
| Header, left-out orders | their numbers and currency |
| Header, overridden | the current computed value beside it, or that it is unavailable |
| List | the value with a mark for *entered by hand*; *Unavailable* in words |
| *Linked records* | *Counts*, and the net amount, beside the gross total shown today; *Left out: other currency*, *Left out: its Organization changed* |
| Analytics cards | how many projects were left out as unavailable, apart from those without a value |
| Settings | from PR-6: the setting; its description says that values entered by hand are kept but not used unless chosen on the project |

**Override (PR-6)**: a writer opens *Value* in place, chooses *Automatic* or *Entered by hand*, and for
the second gives amount and currency, prefilled with the kept manual value. *New project* defaults to
automatic. A closed project offers the same. A reader has no control. The history words the three cases:
set, changed, ended. The merge preview says whether the manual value is in effect.

## 5. Closing (PR-5)

One window for both outcomes, from the existing `CloseProjectDialog`:

- **Lost**: reasons as a checkbox group, at least one; the comment stays.
- **Completed**: opens only when there is something to ask or say, that is, an active win reason or an
  active Organization role. Otherwise completing works as today, without a window.
- **Reminder**, while an Organization role is active: the project's Organizations with their roles, *No
  role* where one is missing, *No Organization* where there is none, and a link to the section. It is
  text, not an error, and never disables the button.
- If the reasons cannot be loaded the window says so and the server decides.
- The project shows all its reasons; the losses card says that shares can add up to more than 100 %.

## 6. Accessibility

Groups are `fieldset` and `legend`; the first invalid control takes focus; states are said in words, not
by colour; targets are at least 44 px on small screens, as in the current dialogs.
