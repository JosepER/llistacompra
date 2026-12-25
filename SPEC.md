# llistacompra: specification

Version 0.3 (draft), 2026-12-06

Repository: <https://github.com/JosepER/llistacompra>, published with GitHub
Pages at <https://joseper.github.io/llistacompra/>.

## 1. Purpose

**llistacompra** is a small static web app for building a supermarket shopping
list and sending it to someone else over WhatsApp.

Typical use:

1. Person A opens the app at home and ticks the products that are needed.
2. The app builds a plain-text shopping list below the checklist.
3. Person A copies the text (or taps "Send via WhatsApp") and sends it to
   person B, who is going to the supermarket.

The app does not need a server, an account or a database. Everything runs in
the browser.

## 2. Goals and non-goals

### Goals

- Tick products from a predefined catalogue quickly, on a phone.
- Set a quantity and an optional comment for each ticked product
  (e.g. "3 × Courgettes", "Bread (organic)").
- Produce a clean, readable text list ready to paste into WhatsApp.
- Full interface in three languages: English, Catalan and Spanish.
- Let users add and delete products in their own catalogue.
- Export the catalogue to a JSON file and import it again later (on the same
  or another device).

### Non-goals (version 1)

- No user accounts, login or cloud sync.
- No real-time sharing between two phones (the list is sent as text).
- No prices, shops or stock tracking.
- No backend of any kind.
- No offline mode (added later: section 6.6).

## 3. Technical constraints

| Topic | Decision | Why |
|---|---|---|
| Hosting | GitHub Pages, served from the `main` branch, repository root | Free, no server; every push to `main` publishes the site |
| Stack | Plain HTML, CSS and JavaScript (ES modules), no framework, no build step | The app is small; no tooling to maintain |
| Storage | `localStorage` in the browser | Keeps the catalogue, ticks and language between visits |
| Default data | `data/products.json` shipped with the app | Easy to edit the initial product list without touching code |
| Translations | One file per language in `i18n/` | Keeps UI text out of the code |
| Browsers | Last 2 versions of Chrome, Safari (iOS), Firefox, Edge | Mobile first; Safari on iPhone is a key target |

Notes:

- Because the default catalogue is loaded with `fetch`, the app must be
  opened through a web server, not by double-clicking `index.html`. For local
  testing: `python3 -m http.server` in the repository folder.
- GitHub Pages serves the site under `/llistacompra/`, so all paths in the
  code must be **relative** (`data/products.json`, not `/data/products.json`).
- The alpha with accounts (section 16) runs the same files from a
  Cloudflare Worker at its own address. On GitHub Pages the app never calls
  the API and behaves exactly as described in sections 1 to 15.

## 4. Languages (i18n)

- Supported languages: `ca` (Catalan), `es` (Spanish), `en` (English).
- **First visit**: pick the language from the browser (`navigator.languages`):
  the first match among `ca`, `es`, `en`; otherwise **English** (the default
  language).
- A language switcher (`CA | ES | EN`) is always visible in the header.
- With a mouse or trackpad, hovering a language button swaps its code for a
  small flag (UK, senyera, Spain) with a gentle fade and small rise. The flags
  are inline SVG in the CSS, not emoji. Touch screens have no hover and see
  only the codes.
- The chosen language is saved in `localStorage` and reused next time.
- The `<html lang>` attribute is updated when the language changes.
- Everything is translated: buttons, labels, messages, category names,
  product names and the generated shopping-list text.

### Language of the generated list

The generated text uses the current interface language by default. A small
selector next to the text ("List language: CA / ES / EN") lets the user send
the list in a different language from the one they use in the app (for example,
the app in English, the list in Catalan for the partner).

### Missing translations

Product names are stored in all three languages when available. If a name is
missing in the requested language, use this fallback order:

1. Requested language.
2. The language in which the product was created (see 6.3).
3. Any non-empty name (`ca`, then `es`, then `en`).

## 5. Screens and layout

Single page, mobile first, one column. From top to bottom:

```
+------------------------------------------+
| llistacompra            [CA] [ES] [EN]   |  header
+------------------------------------------+
| [ Search products...               ]     |  filter box
|                                  [Done]  |  only in edit mode
+------------------------------------------+
| VEGETABLES                               |
|  [ ] Carrots                             |
|  [x] Courgettes      [+c]  [-]  3  [+]   |
| FRUIT                                    |
|  [ ] Pineapple                           |
| DAIRY AND EGGS                           |
|  [x] Milk (brick)    [=] [+c] [-] 2 [+]  |
|      Whole                               |
| BREAD AND BAKERY                         |
|  [x] Bread           [=] [+c] [-] 1 [+]  |
|      (Any type v)                        |
|      [ organic                     ]     |
| ...                                      |
+------------------------------------------+
| Your list (2)            [Clear ticks]   |
| (?) How to                               |
| +--------------------------------------+ |
| | 🛒 Shopping list                     | |
| | *Vegetables*                         | |
| | - 3 × Courgettes                     | |
| | *Bread and bakery*                   | |
| | - Bread (organic)                    | |
| +--------------------------------------+ |
| List language: [CA] [ES] [EN]            |
| [ Copy text ]   [ Send via WhatsApp ]    |
+------------------------------------------+
| Product list: [Edit product list]        |
|   [Restore defaults]                     |
|   ▸ Advanced options (closed)            |
|       [Export JSON] [Import JSON]        |
+------------------------------------------+
```

Above the app name, a greeting: "Hello {name}" (EN), "Bon dia {name}"
(CA), "Hola {name}" (ES), with the account's display name in the alpha
with accounts (section 16). In guest mode (GitHub Pages, or the alpha
without an account) there is no name, so it shows only "Hello" /
"Bon dia" / "Hola".

`[+c]` is the "Add comment" button; the comment field only appears after
tapping it (as on the Bread row). `[=]` is the "More options" button, only
on products that have variants (section 6.1): it opens the variant picker,
drawn as `(Any type v)` on the Bread row: a button per kind, below the row.
The chosen variant shows in small text under the name (as on the Milk row).

On wide screens (≥ 900 px) the checklist and the generated list can sit side
by side, with the generated list sticky on the right.

## 6. Features

### 6.1 Checklist

- Products are grouped by category, in the category order defined in the data
  (categories with ticked products first, see below).
- Within a category, products are sorted alphabetically in the current
  language (using `Intl.Collator` so accents sort correctly).
- Each product is a checkbox with a large tap target (at least 44 × 44 px).
  Tapping anywhere on the row toggles it.
- Ticked rows are visually highlighted.
- **Quantity**: a ticked row shows a stepper (`−` number `+`). The quantity
  starts at 1, goes from 1 to 99, and can also be typed. The quantity counts
  units of the product as named in the catalogue: the product name carries
  the format or size when it matters (e.g. "Milk (brick)", "Coconut milk
  (200 ml)"), so "2 × Milk (brick)" means two bricks.
- **Variant**: some products come in kinds that matter when shopping
  (milk: whole, semi-skimmed...; garbage bags: normal, compost). A ticked
  row of such a product shows a "More options" button (sliders icon) next
  to the quantity. Tapping it shows a row of buttons, "Any type" and one
  per kind; chosen ones are filled. **Several kinds can be chosen**
  (owner's request, 2026-12-22): each is a line of the list, with its own
  row, quantity and comment, and the kind in small text under the name.
  The first kind chosen turns the "Any type" row into that kind, keeping
  its quantity and comment; tapping a chosen kind takes its row off, and
  taking off the last one goes back to "Any type". Tapping "Any type"
  replaces the kinds with one row (rows with different comments stay). Unticking a row takes off only that
  kind. The buttons are folded by default (open ones are only remembered
  for the visit) and sit under the product's last row. Only products with
  `variants` in the catalogue (section 7.1) show the button. The variant
  names are part of the catalogue, so they are translated like product
  names.
- **Comment**: a ticked row shows a small "Add comment" button (speech-bubble
  icon) next to the quantity. Tapping it opens a one-line text field
  ("Comment (optional)…") below the row, for extra details such as
  "organic", "if available" or "the ripe ones". The field is hidden by
  default so a ticked row stays one line high; it stays open while it holds
  text, and closes again if left empty and Enter is pressed. Max 80
  characters. Comments are sent exactly
  as typed (they are not translated).
- **The same product again** (owner's request, 2026-12-23): a product can
  be on the list several times when the kind **or the comment** differs,
  such as `Bin bags (organic)` and `Bin bags (normal)`; each has its own
  row and quantity. "Repeat", next to the comment field, adds a row of the
  same kind and puts the cursor in its comment (or goes to the row without
  a comment, if there is one). Two rows never say the same: when a comment
  is changed into that of another row (ignoring capitals and accents), the
  two become one and their quantities are added.
- Unticking a row resets its quantity to 1, its variant to "Any type"
  and clears its comment.
- Ticks, quantities, variants and comments are saved in `localStorage`, so closing the
  tab does not lose the list.
- **Only ticked products are shown** (owner's request, 2026-12-12): the
  checklist shows every category heading but, under it, only the ticked
  products, so it reads as the list rather than the whole catalogue. A
  hint says so: "Only ticked products are shown. Search, tap a category or
  use voice to add more." Tapping a category heading **opens** it (all its
  products; the chevron points down) and tapping again closes it;
  "Close categories" above the checklist closes every open one. Open
  categories last only for the visit. A search shows every matching
  product, and edit mode (static pre-alpha) shows everything, so nothing
  needs opening then. A product unticked in a closed category stays on
  screen until the next search or category change, so a slip of the
  finger can be undone in place. Headings show how many of their products
  are ticked.
- **Categories with ticked products come first** (owner's request,
  2026-12-25: say the products and see them ticked, without scrolling),
  then the others, each part in the catalogue's order. The order stays
  still while a category is open or a product was just unticked, so rows
  do not move under the finger. A search, edit mode and the generated
  list keep the catalogue's order.
- **Search box**: filters products by name in the current language, ignoring
  case and accents ("platan" finds "Plàtan"). Ticked products stay ticked
  when hidden by the filter.
- **Clear ticks** button: unticks everything. Shows an "Undo" option for a
  few seconds instead of a confirmation dialog.

### 6.2 Generated shopping list

- Appears below the checklist and updates instantly with every tick.
- At the top, under the heading, a "How to" button opens a pop-up. In the
  alpha: "Tap “Use voice” at the top…", "Or… search for a product, or open
  a category…", and "Product not there? Dictate it! Or add it by hand by
  tapping “Edit product list”". On GitHub Pages, without voice, only the
  search line and "Product not there? Add it by tapping “Edit product
  list”".
- Shows a counter of ticked products.
- When nothing is ticked, show a hint instead ("Tick products to build your
  list").
- The text is shown in a read-only box, so the user can also select it by
  hand.

**Text format** (plain text, WhatsApp friendly):

```
🛒 Llista de la compra

*Verdura*
- Pastanagues
- 3 × Carbassons

*Làctics i ous*
- 2 × Llet (brick), sencera
- Iogurt, 0% greix

*Pa i forn*
- Pa (ecològic)

*Carn i peix*
- Pollastre (bio si n'hi ha)
```

Rules:

- First line: a title in the list language ("Shopping list" / "Llista de la
  compra" / "Lista de la compra").
- Products grouped by category; the category name in WhatsApp bold
  (`*...*`). Only categories with ticked products appear.
- One product per line, starting with `- `. Each kind and comment of a
  product is a line of its own, "Any type" first and then in catalogue
  order.
- Quantity: when it is more than 1, write it before the name as `N × `
  (`- 3 × Carbassons`). When it is 1, leave it out (`- Pastanagues`).
- Variant: when one is chosen, add it after the name and a comma, in the
  list language (`- 2 × Llet (brick), sencera`). A comma, not brackets,
  so it does not mix with the format in the name or with the comment.
  A variant id that the product no longer has is left out.
- Comment: when not empty, add it in brackets after the name (and the
  variant) (`- Pa (ecològic)`). With all three:
  `- 2 × Llet (brick), sencera (sense lactosa)`.
- Products in the same order as the checklist.
- Option (setting, default on): "Group by category". When off, a flat list
  without category headings.

**Actions**:

- **Copy text**: copies the text with the Clipboard API
  (`navigator.clipboard.writeText`) and shows a short "Copied!" message. If
  the Clipboard API is unavailable, select the text in the box so the user
  can copy it by hand.
- **Send via WhatsApp**: opens `https://wa.me/?text=<url-encoded text>`, which
  opens WhatsApp (app or web) with the message ready to send and lets the
  user pick the contact.
- **Share** (only shown when `navigator.share` exists, mostly on phones):
  opens the system share sheet with the text.

### 6.3 Managing the product catalogue

The catalogue is the list of products shown as checkboxes. It is separate from
the ticked shopping list.

- **Edit product list**, in the "Product list" card, is the only way to
  change the products. Without an account it switches the checklist into
  edit mode and scrolls up to the add-product form; a **Done** button next
  to the search box leaves it. Edit mode avoids deleting products by
  accident while ticking. (With an account it opens the chooser instead:
  section 16.)
- In edit mode (checkboxes are hidden; ticks are kept):
  - Each product shows a delete button (🗑). Deleting removes the product from
    the catalogue (and its tick, if any). An "Undo" message appears for a few
    seconds.
  - An **Add product** form appears with:
    - Name (required, in the current language).
    - Optional names in the other two languages (collapsed under "Add
      translations").
    - Category (dropdown, default "Other").
  - Validation:
    - Name cannot be empty or only spaces; trimmed; max 60 characters.
    - No duplicates in the same category: comparison ignores case and accents
      in the current language. Show an inline message if it exists already.
  - Optional (nice to have): edit an existing product's names or category.
- User-added products have no variants in version 1 (variants come from
  the default catalogue or an imported file).
- User-added products get an id such as `user-<random uuid>` (from
  `crypto.randomUUID()`) and record the language they were created in
  (`createdIn`), used for the translation fallback in section 4.
- Categories are fixed in version 1 (users cannot add or delete categories).
- All catalogue changes are saved in `localStorage` immediately.
- **Restore defaults**: replaces the catalogue with the shipped
  `data/products.json`, after a confirmation step (this one is destructive, so
  it uses an explicit confirm, shown in the page, not a browser `alert`).

### 6.4 Export and import (JSON)

Both buttons sit in an "Advanced options" group under the product list
card, closed until the person opens it, because few people need the file.

**Export JSON**: downloads the current catalogue (categories and products, not
the ticks) as a file named `llistacompra-products-YYYY-MM-DD.json`.

**Import JSON**: opens a file picker (`.json`). After reading and validating the
file, the user chooses:

- **Replace**: the imported catalogue replaces the current one.
- **Merge**: products from the file are added; products whose `id` already
  exists are updated with the imported names and category, and with the
  imported variants when the file has any for that product (an older file
  without variants keeps the current ones).

After import, ticks for products that no longer exist are dropped. A message
reports the result ("24 products imported").

**Validation** (reject the whole file with a clear message if any check fails):

- Valid JSON.
- `app` is `"llistacompra"` and `schemaVersion` is a supported number
  (1 or 2).
- `categories` and `products` are arrays.
- Every product has a non-empty string `id`, a `categoryId` that exists, and
  at least one non-empty name in `name`.
- No duplicate ids.
- `variants`, when present, is an array whose items each have an `id`
  that is unique within the product and at least one non-empty name.
- File size under 1 MB.

The same JSON format is used for the shipped default file (section 7), so the
owner can edit the defaults, or a user can export, edit by hand and import.

### 6.5 Saved lists

A **saved list** is a named set of items (quantity, variant, comment),
such as "Weekly basics" or one per supermarket ("Mercadona", "Bonpreu"),
that goes onto the current list in one tap. It works the same with and
without an account; only where it is kept differs.

- **Saved lists** (a button at the end of the list card) opens a sheet.
  The button carries a small "New" badge while the feature is new.
- **Save current list**: type a name and save what is ticked now. A name
  that already exists (ignoring case and accents) updates that list
  instead of making a second one. Refused when nothing is ticked.
- Each saved list shows its name, item count and its first five product
  names, with two buttons:
  - **Add to my list**: adds its lines that are not on the list yet. Lines
    already there keep their own quantity. A product on the list with
    another kind or comment is added; a saved line with neither ("milk")
    counts as there when any line of that product is.
  - **Replace my list**: empties the current list first, then adds it.

  Both close the sheet and show "3 added to your list" (", 2 were already
  on the list") with **Undo**, which puts the list back as it was.
- **More** → **Update from current list** (the saved list takes what is
  ticked now), **Rename**, **Delete** (asks first; the current list does
  not change).
- Items whose product is no longer in the checklist: with an account the
  product joins the household's checklist again (it is their own
  choice); one that no longer exists, or a product deleted in guest mode,
  is left out and counted ("1 no longer in your products, left out").
- Limits: 10 saved lists, 99 items each, names up to 40 characters.
- Messages about changes in the sheet show in the sheet itself (a toast
  would sit under the open dialog).

Without an account the lists stay in this browser
(`llistacompra.savedLists`). With an account they belong to the
**household**, like the checklist: linked people see the same lists
(fetched each time the sheet opens). Joining a shared household brings
your saved lists along (a name the household already uses gets
" (your name)" added); stopping sharing takes a copy. When the admin
merges a duplicate product, saved lists follow the merge. "Export my
data" includes them. Loading a list in account mode ticks items one by
one, exactly as ticking by hand, so it works offline and syncs to the
other phones.

### 6.6 Installing on a phone

The site is also an app for Android phones and iPhones (an installable web
app): the same code, accounts and updates, with its own icon and no browser
bars. There is no separate project and no Play Store or App Store entry.

- **Get the app**: a card under "Your list" with "Install app", shown only
  when the browser can install it (Chrome, Edge, Samsung Internet; also on
  computers). It opens the browser's own prompt and disappears afterwards.
  Chrome's menu, "Add to Home screen", does the same.
- **iPhone and iPad** never offer to install a site, so in Safari, Chrome,
  Firefox and Edge there the card always shows and "Install app" opens the
  steps (Share, "Add to Home Screen", "Add"). The installed app differs:
  - iOS copies the login cookie once, when the app is added (iOS 17.2 or
    later), so an account stays logged in; it is the same session, so
    logging out of one logs out the other. Older versions ask for the
    personal link. A list without an account is not copied.
  - WhatsApp opens directly (`whatsapp://send`): `wa.me` would open as a
    web page over the app. "Share" and "Copy text" work without WhatsApp.
  - iOS may ask for the microphone again each time the app is opened. A
    refusal gets its own advice, as there are no site settings to go to.
- **Without a connection** the app opens from a copy of its files
  (`sw.js`), with the list saved on the device; changes with an account are
  sent when the connection returns. Voice, saved lists of an account, the
  admin page and logging in need a connection.
- **Updates**: with a connection the network always wins, so a deploy
  arrives on the next opening. If the page takes over 4 seconds, the copy
  opens instead; the account check gives up after 8 seconds.
- Each address (GitHub Pages, alpha, pre-deployment) installs as its own
  app. The pre-deployment's is called "Test llista".

## 7. Data model

### 7.1 Catalogue file (default data and export/import format)

```json
{
  "app": "llistacompra",
  "schemaVersion": 2,
  "exportedAt": "2026-12-06T10:00:00Z",
  "categories": [
    {
      "id": "fruit",
      "name": { "en": "Fruit", "ca": "Fruita", "es": "Fruta" }
    }
  ],
  "products": [
    {
      "id": "apples",
      "categoryId": "fruit",
      "name": { "en": "Apples", "ca": "Pomes", "es": "Manzanas" }
    },
    {
      "id": "milk-brick",
      "categoryId": "dairy-eggs",
      "name": { "en": "Milk (brick)", "ca": "Llet (brick)", "es": "Leche (brick)" },
      "variants": [
        { "id": "whole", "name": { "en": "whole", "ca": "sencera", "es": "entera" } },
        { "id": "skimmed", "name": { "en": "skimmed", "ca": "desnatada", "es": "desnatada" } }
      ]
    },
    {
      "id": "user-3f2a9c1e-7b4d-4e0a-9d1f-2c6b8e5a1f00",
      "categoryId": "other",
      "name": { "ca": "Paper de forn" },
      "createdIn": "ca"
    }
  ]
}
```

Field notes:

- `schemaVersion`: integer; increase it when the format changes and keep a
  migration function for old files. Current: **2**. Version 2 added
  `variants`; version 1 files are still read (they simply have no
  variants) and everything is written as version 2.
- `exportedAt`: ISO 8601 timestamp; informative only, absent in the default
  file.
- `name`: object with optional `en`, `ca`, `es` keys; at least one required.
- `createdIn`: optional; only for user-added products.
- `variants`: optional; the kinds of the product the user can pick from
  (section 6.1). Each has an `id` (unique within the product) and a `name`
  per language, written as it reads after the product name in the list
  ("whole", "0% fat", "Greek"); the picker shows it with a capital first
  letter. Leave it out for products where the kind does not matter.
- Category order in the array is the display order.

### 7.2 `localStorage` keys

| Key | Content |
|---|---|
| `llistacompra.catalogue` | The catalogue, same format as 7.1 |
| `llistacompra.ticked` | Lines of the list, keyed by product id, by `productId~variantId` when a kind was chosen, and with a suffix when the same kind is there again with another comment (`bin-bags~~1x2y3z`; letters and digits made from the comment, so two phones adding the same write one line): `{ "milk-brick~whole": { "quantity": 2, "variantId": "whole", "comment": "" } }` (`variantId` is `""` for "Any type"; older entries, keyed by product id alone, are moved when read). Saved lists and the alpha's lists use the same keys |
| `llistacompra.uiLanguage` | `"ca"`, `"es"` or `"en"` |
| `llistacompra.listLanguage` | `"ca"`, `"es"` or `"en"` (language of the generated text) |
| `llistacompra.settings` | `{ "groupByCategory": true }` |
| `llistacompra.savedLists` | Saved lists (section 6.5): `[{ "id": "…", "name": "Weekly basics", "items": { "eggs": { "quantity": 12, "variantId": "", "comment": "" } }, "updatedAt": "2026-12-15T10:00:00.000Z" }]` |

On first visit (no `llistacompra.catalogue`), load `data/products.json` and
save it to `localStorage`. After that, the stored catalogue is the source of
truth; updates to the shipped default file do not overwrite the user's
catalogue (they can use **Restore defaults**).

Exception, once per format change: when the stored catalogue was saved
with an older `schemaVersion`, the app loads `data/products.json` at
start-up and upgrades the stored catalogue. From version 1 to 2 it gives
the variants of the default file to products with the same id that have
none, and adds the products new in version 2 (`skyr`) unless the user
already has them. Names, categories, deleted products and user-added
products are left alone. If the default file cannot be loaded, the stored
catalogue is used as it is.

## 8. Default catalogue

Starter list based on the owner's usual shopping, plus a few common extras.
The source of truth is `data/products.json`; this table documents it.

When the format or size matters, it goes in the product name in brackets
(e.g. "Milk (brick)"), so the quantity is always "how many of these".

| Category id | EN | CA | ES |
|---|---|---|---|
| `fruit-veg` | Vegetables | Verdura | Verdura |
| `fruit` | Fruit | Fruita | Fruta |
| `dairy-eggs` | Dairy and eggs | Làctics i ous | Lácteos y huevos |
| `bakery` | Bread and bakery | Pa i forn | Pan y panadería |
| `meat-fish` | Meat and fish | Carn i peix | Carne y pescado |
| `plant-protein` | Pulses and plant protein | Llegums i proteïna vegetal | Legumbres y proteína vegetal |
| `pantry` | Pantry | Rebost | Despensa |
| `drinks` | Drinks | Begudes | Bebidas |
| `household` | Household and cleaning | Casa i neteja | Hogar y limpieza |
| `other` | Other | Altres | Otros |

Fruit and vegetables used to be one category, `fruit-veg`. When they were
split, `fruit-veg` kept its id and became "Vegetables", so products that
households already suggested there, saved lists and catalogues saved in the
browser stay valid; fruit moved to the new `fruit` category. Re-seeding the
alpha database moves the starter fruit; a household's own suggested fruit
stays under Vegetables until the admin moves it.

| Product id | Category | EN | CA | ES |
|---|---|---|---|---|
| `carrots` | fruit-veg | Carrots | Pastanagues | Zanahorias |
| `potatoes` | fruit-veg | Potatoes | Patates | Patatas |
| `courgettes` | fruit-veg | Courgettes | Carbassons | Calabacines |
| `onions` | fruit-veg | Onions | Cebes | Cebollas |
| `garlic` | fruit-veg | Garlic | Alls | Ajos |
| `tomatoes` | fruit-veg | Tomatoes | Tomàquets | Tomates |
| `lettuce` | fruit-veg | Lettuce | Enciam | Lechuga |
| `lemons` | fruit | Lemons | Llimones | Limones |
| `apples` | fruit | Apples | Pomes | Manzanas |
| `bananas` | fruit | Bananas | Plàtans | Plátanos |
| `pineapple` | fruit | Pineapple | Pinya | Piña |
| `blackberries` | fruit | Blackberries | Mores | Moras |
| `raspberries` | fruit | Raspberries | Gerds | Frambuesas |
| `milk-brick` | dairy-eggs | Milk (brick) | Llet (brick) | Leche (brick) |
| `yoghurt` | dairy-eggs | Yogurt | Iogurt | Yogur |
| `skyr` | dairy-eggs | Skyr | Skyr | Skyr |
| `cottage-cheese` | dairy-eggs | Cottage cheese | Formatge cottage | Queso cottage |
| `butter` | dairy-eggs | Butter | Mantega | Mantequilla |
| `eggs` | dairy-eggs | Eggs | Ous | Huevos |
| `bread` | bakery | Bread | Pa | Pan |
| `chicken` | meat-fish | Chicken | Pollastre | Pollo |
| `salmon` | meat-fish | Salmon | Salmó | Salmón |
| `tuna-tin` | meat-fish | Tuna (tin) | Tonyina (llauna) | Atún (lata) |
| `tofu` | plant-protein | Tofu | Tofu | Tofu |
| `plant-based-fillets` | plant-protein | Plant-based fillets | Filets vegetals | Filetes vegetales |
| `chickpeas` | plant-protein | Chickpeas | Cigrons | Garbanzos |
| `lentils` | plant-protein | Lentils | Llenties | Lentejas |
| `rice` | pantry | Rice | Arròs | Arroz |
| `pasta` | pantry | Pasta | Pasta | Pasta |
| `olive-oil` | pantry | Olive oil | Oli d'oliva | Aceite de oliva |
| `soy-sauce` | pantry | Soy sauce | Salsa de soja | Salsa de soja |
| `coconut-milk` | pantry | Coconut milk (200 ml) | Llet de coco (200 ml) | Leche de coco (200 ml) |
| `coffee` | pantry | Coffee | Cafè | Café |
| `water` | drinks | Water | Aigua | Agua |
| `toilet-paper` | household | Toilet paper | Paper higiènic | Papel higiénico |
| `kitchen-roll` | household | Kitchen roll | Paper de cuina | Papel de cocina |
| `garbage-bags` | household | Garbage bags | Bosses d'escombraries | Bolsas de basura |
| `washing-up-liquid` | household | Washing-up liquid | Rentaplats | Lavavajillas |

Products with variants (EN / CA / ES), in picker order:

| Product id | Variants |
|---|---|
| `milk-brick` | whole / sencera / entera; semi-skimmed / semidesnatada / semidesnatada; skimmed / desnatada / desnatada; lactose-free / sense lactosa / sin lactosa |
| `yoghurt` | natural; 0% fat / 0% greix / 0% grasa; Greek / grec / griego; flavoured / de sabors / de sabores |
| `skyr` | natural; flavoured / de sabors / de sabores |
| `bread` | white / blanc / blanco; wholemeal / integral / integral; seeded / amb llavors / con semillas |
| `rice` | white / blanc / blanco; brown / integral / integral; basmati; round (paella) / rodó (paella) / redondo (paella) |
| `coffee` | ground / molt / molido; beans / en gra / en grano; capsules / càpsules / cápsulas |
| `water` | still / sense gas / sin gas; sparkling / amb gas / con gas |
| `tofu` | firm / ferm / firme; silken / sedós / sedoso; smoked / fumat / ahumado |
| `garbage-bags` | normal / normals / normales; compost / compostables / compostables |

## 9. Interface text (initial set)

All strings live in `i18n/en.json`, `i18n/ca.json`, `i18n/es.json` with the
same keys. Starting set:

| Key | EN | CA | ES |
|---|---|---|---|
| `app.title` | llistacompra | llistacompra | llistacompra |
| `greeting.named` | Hello {name} | Bon dia {name} | Hola {name} |
| `greeting.guest` | Hello | Bon dia | Hola |
| `search.placeholder` | Search products… | Cerca productes… | Buscar productos… |
| `catalogue.editList` | Edit product list | Edita la llista de productes | Editar la lista de productos |
| `edit.toggleOff` | Done | Fet | Hecho |
| `edit.add` | Add product | Afegeix un producte | Añadir producto |
| `edit.name` | Name | Nom | Nombre |
| `edit.category` | Category | Categoria | Categoría |
| `edit.translations` | Add translations | Afegeix traduccions | Añadir traducciones |
| `edit.duplicate` | This product already exists | Aquest producte ja existeix | Este producto ya existe |
| `edit.deleted` | Product deleted | Producte esborrat | Producto eliminado |
| `common.undo` | Undo | Desfés | Deshacer |
| `list.heading` | Your list | La teva llista | Tu lista |
| `list.empty` | Tick products to build your list | Marca productes per fer la llista | Marca productos para crear la lista |
| `list.textTitle` | Shopping list | Llista de la compra | Lista de la compra |
| `list.language` | List language | Idioma de la llista | Idioma de la lista |
| `list.groupByCategory` | Group by category | Agrupa per categoria | Agrupar por categoría |
| `item.quantity` | Quantity | Quantitat | Cantidad |
| `item.decrease` | Fewer | Menys | Menos |
| `item.increase` | More | Més | Más |
| `item.comment` | Comment (optional)… | Comentari (opcional)… | Comentario (opcional)… |
| `item.repeat` | Repeat | Repeteix | Repetir |
| `item.variantAny` | Any type | Qualsevol tipus | Cualquier tipo |
| `item.variant` | Type of {name} | Tipus de {name} | Tipo de {name} |
| `list.clear` | Clear ticks | Desmarca-ho tot | Desmarcar todo |
| `list.copy` | Copy text | Copia el text | Copiar texto |
| `list.copied` | Copied! | Copiat! | ¡Copiado! |
| `list.whatsapp` | Send via WhatsApp | Envia per WhatsApp | Enviar por WhatsApp |
| `list.share` | Share | Comparteix | Compartir |
| `catalogue.advanced` | Advanced options | Opcions avançades | Opciones avanzadas |
| `catalogue.export` | Export JSON | Exporta JSON | Exportar JSON |
| `catalogue.import` | Import JSON | Importa JSON | Importar JSON |
| `catalogue.replace` | Replace | Substitueix | Reemplazar |
| `catalogue.merge` | Merge | Combina | Combinar |
| `catalogue.imported` | {count} products imported | S'han importat {count} productes | Se han importado {count} productos |
| `catalogue.invalid` | This file is not a valid product list | Aquest fitxer no és una llista de productes vàlida | Este archivo no es una lista de productos válida |
| `catalogue.restore` | Restore defaults | Restaura els predeterminats | Restaurar predeterminados |
| `catalogue.restoreConfirm` | This replaces your product list with the default one. Continue? | Això substituirà la teva llista de productes per la predeterminada. Vols continuar? | Esto reemplazará tu lista de productos por la predeterminada. ¿Continuar? |

Catalan and Spanish wording to be reviewed by a native speaker.

## 10. File structure

```
llistacompra/
├── index.html
├── admin.html          # alpha only: owner's admin page (section 16)
├── manifest.webmanifest # name and icons of the installed app (section 6.6)
├── sw.js               # service worker: opens the app without a connection
├── icons/              # app icon: SVG source and PNG sizes
├── .assetsignore       # alpha only: files the Worker must not serve
├── css/
│   ├── styles.css
│   └── themes/         # pre-prod themes, when there are any (section 15)
├── js/
│   ├── main.js          # start-up: load data, wire events, first render
│   ├── state.js         # load/save state in localStorage
│   ├── catalogue.js     # pure functions: add, delete, merge, validate catalogue
│   ├── shopping-list.js # pure function: ticked products -> WhatsApp text
│   ├── saved-lists.js   # pure functions: save, rename, load saved lists
│   ├── render-saved-lists.js # DOM of the "Saved lists" sheet
│   ├── i18n.js          # language detection, string lookup, name fallback
│   ├── render.js        # DOM rendering of checklist, list and forms
│   ├── install.js       # "Install app" card, registers sw.js
│   ├── whatsapp.js      # links that open WhatsApp with a text
│   ├── version.js       # pure: version tag (stage, calendar version, commit)
│   ├── build-info.js    # deploy facts, rewritten by the workflow before a deploy
│   ├── api.js           # alpha: API client, start-up detection, link parsing
│   ├── account.js       # alpha: login, account card, sharing, choose products
│   ├── sync.js          # alpha: offline queue and 30-second list refresh
│   ├── household.js     # alpha: pure helpers (member initials)
│   ├── render-account.js # alpha: DOM of the account card and chooser
│   ├── voice-input.js   # alpha: "Use voice" (record, text, suggestions, apply)
│   ├── voice-feedback.js # alpha: "That's not what I meant" under a voice answer
│   ├── voice.js         # alpha: pure checks and words of voice suggestions
│   ├── render-voice.js  # alpha: DOM of the suggested changes
│   ├── admin.js         # alpha: admin page (admin.html)
│   └── render-admin.js  # alpha: DOM of the admin page
├── i18n/
│   ├── ca.json
│   ├── es.json
│   └── en.json
├── data/
│   └── products.json    # default catalogue (format of section 7.1)
├── preprod/
│   └── index.html       # side-by-side preview of production and themes
├── tests/
│   ├── logic.test.js    # unit tests of the pure functions (`npm test`)
│   ├── alpha.test.js    # unit tests of the alpha's pure helpers
│   ├── install.test.js  # manifest, icons and sw.js
│   ├── saved-lists.test.js # unit tests of js/saved-lists.js
│   └── voice.test.js    # unit tests of js/voice.js
├── server/              # alpha backend: Cloudflare Worker + MongoDB (own README)
├── docs/
│   └── ALPHA_BACKEND_PLAN.md
├── package.json         # only to run the tests; no dependencies
├── .nojekyll            # tells GitHub Pages to serve the files as they are
├── SPEC.md              # this document
├── HANDOVER.md          # project state for the next person or agent
├── AGENTS.md            # rules for coding agents (CLAUDE.md points here)
└── README.md
```

Design notes:

- Keep the logic (catalogue changes, text generation, validation) in **pure
  functions** that take data and return new data, without touching the DOM or
  `localStorage`. This makes them easy to test.
- Rendering re-draws the affected section from state after each change
  (simple "state → render" pattern; no framework needed at this size).
- Use JSDoc comments with types on every function.

## 11. Non-functional requirements

- **Mobile first**: usable one-handed on a 360 px wide screen; no horizontal
  scrolling; inputs at least 16 px font so iOS does not zoom.
- **Accessibility**: real `<input type="checkbox">` with `<label>`; keyboard
  usable; visible focus; status messages ("Copied!", "Product deleted") in an
  `aria-live` region; colour contrast WCAG AA.
- **Performance**: loads fast on mobile data; no external fonts or libraries
  required.
- **Privacy**: no analytics, no cookies, no data leaves the device except when
  the user sends the text to WhatsApp.
- **Dark mode**: follow `prefers-color-scheme`.

## 12. Acceptance criteria

1. On first visit in a browser set to Catalan, the interface is in Catalan
   and shows the default catalogue grouped by category. In a browser set to
   German, the interface is in English.
2. Ticking "Pomes" and "Ous" shows a list titled "🛒 Llista de la compra"
   with both items under their bold category names. Then ticking
   "Carbassons" with quantity 3, and "Pa" with the comment "ecològic", adds
   the lines `- 3 × Carbassons` and `- Pa (ecològic)`. Unticking "Pa" and
   ticking it again shows quantity 1 and an empty comment.
3. Switching the list language to Spanish changes the text to "Lista de la
   compra", "Manzanas", "Huevos" without changing the ticks.
4. "Copy text" puts exactly the shown text in the clipboard.
5. "Send via WhatsApp" opens WhatsApp with the text pre-filled.
6. Reloading the page keeps ticks, quantities, comments, language and
   catalogue changes.
7. In edit mode, adding "Paper de forn" in Catalan makes it appear in the
   checklist; in English it shows "Paper de forn" (fallback).
8. Adding a product that already exists in the same category (e.g. "pomes")
   is refused with a message.
9. Deleting a ticked product removes it from the checklist and from the
   generated list; "Undo" brings both back.
10. Exporting, then restoring defaults, then importing the exported file
    (Replace) gives back the same catalogue.
11. Importing a malformed file shows an error and changes nothing.
12. The app works with no network access to third-party servers (only its own
    files).
13. Ticking "Milk (brick)" and tapping "More options" shows its kinds;
    choosing "Whole"
    and quantity 2 writes `- 2 × Milk (brick), whole`, and switching the
    list language to Catalan writes `- 2 × Llet (brick), sencera`.
    Choosing "Skimmed" too adds a second row and `- Milk (brick), skimmed`.
    Products without variants (e.g. "Apples") show no picker.
14. The site works at `https://joseper.github.io/llistacompra/` (relative
    paths load correctly under the `/llistacompra/` sub-path).

## 13. Possible later additions

- Free-text extra items for the current list only, without adding them to the
  catalogue.
- User-defined categories and ordering (e.g. in the order of the supermarket
  aisles).
- Reorder products by drag and drop.
- Share the catalogue by link (encoded in the URL) instead of a file.

## 14. Open questions

Resolved in version 0.2: quantities and comments are in version 1; English
is the default language; hosting on GitHub Pages; no offline mode
(changed on 2026-12-24, section 6.6);
"Pan no pan" is just bread (merged into "Bread").

Resolved in version 0.3:

- The **Market** theme is the production look (section 15).
- "Yogur de los dos" just means yogurt: one "Yogurt" product, plus a
  separate "Skyr" product. Kinds (natural, 0% fat, Greek...) are picked
  with the new per-product variants (section 6.1).
- Coconut milk is 200 ml (a small brick).

No open questions right now.

## 15. Pre-production themes

Candidate visual designs are tried out without touching production:

- Each theme is one stylesheet in `css/themes/<name>.css`, loaded on top of
  `css/styles.css`. It overrides the design tokens (CSS custom properties)
  and restyles a few components; it never changes HTML or JavaScript.
- A theme is only applied when the URL has `?theme=<name>`; `index.html`
  accepts only the names in its `previewThemes` list. Without the parameter
  the app looks exactly like production.
- Every theme shows a "PRE-PROD · <NAME> THEME" banner at the top.
- `preprod/index.html` shows production and every theme side by side in
  phone-sized frames.
- Themes use system fonts only (no font downloads), in line with section 11.

Current candidates: none. `previewThemes` is empty.

History: in version 0.3 the owner chose **Market** (deep green, lime,
orange and raspberry on cream, serif logo, "stamp" category badges, green
list card) and it became the production look in `css/styles.css`. The
other candidate, **Pop** (hot pink and butter yellow), was retired; it is
in the git history (`css/themes/pop.css`) if it is wanted again, but it
was written on top of the old look and would need rework.

To promote a theme to production: move its token values into `:root` in
`css/styles.css` (and its component rules into the matching sections),
then delete the theme file and its name from `previewThemes`.

## 16. Alpha with accounts

A separate deployment for the owner, family and friends, planned in
[docs/ALPHA_BACKEND_PLAN.md](docs/ALPHA_BACKEND_PLAN.md) and set up with
[server/README.md](server/README.md). It runs the same app from a
Cloudflare Worker, with MongoDB Atlas behind a JSON API (`api/v1/`).

Deployment: every push to `main` that changes the app or `server/` runs
the tests and deploys the Worker (`.github/workflows/alpha.yml`). The same
workflow has a manual "Run workflow" button for `deploy`, `setup-indexes`,
`seed` and `copy-alpha`, on the alpha (only from `main`) or the
**pre-deployment**: a second Worker, `llistacompra-pre-deployment`, with
its own database, where any branch can be deployed and tried before it is
merged. `copy-alpha` fills the pre-deployment's database with a copy of
the alpha's (without logins), so the same personal links work there. The
workflow never creates admin accounts or links, because the repository's
workflow logs are public. Steps: server/README.md, "Pre-deployment".

**Version tag.** A small label at the top right of the header (also on
the welcome screen) says where the page runs and which code it is:
"Alpha · v2026.12.12 · 39e7746" or, in white on red, "Pre-deployment ·
v2026.12.12 · 39e7746". The version is the commit date (calendar
versioning, nothing to bump by hand) and the commit is its first 7
characters. The workflow writes both into `js/build-info.js` just before
each deploy; the committed file is empty, so GitHub Pages shows only
"Pre-alpha" and a local server "Local copy" (`js/version.js`).

How the app decides what to do at start-up:

| Where | What happens |
|---|---|
| GitHub Pages (`*.github.io`) | Guest mode, exactly as before; no API call is made |
| Alpha address, logged in | Account mode (below) |
| Alpha address, not logged in | Welcome screen: open or paste your personal link, or "Continue without account" (guest mode, remembered on the device) |
| Alpha address, offline, logged in before | Account mode from the copy saved on the device |

**Logging in.** The owner creates each account on the admin page and sends
a personal link (`…/#key=<key>`). Opening it logs the browser in for a year
(renewed on use) and removes the key from the address bar. "New link" on
the admin page makes a new key; the old link and every device of that
person stop working. There is no email or password.

**Guest accounts and invite links.** On the admin page, "Create a guest
and get the link" makes the next **guest account**, named `guest1`,
`guest2`… (a counter, so a deleted guest's number is never reused), with
its own household, and shows its personal link like any other. The first
time a guest account opens the app, a "What is your name?" dialog that
cannot be closed or skipped asks for the name the household will see
(`POST api/v1/me/name`); the admin page then lists it as "guest1 · Laia".
A guest made by the admin can invite **one** person: "Invite someone" in
the account card (instead of "Share my list") makes an **invite link**
(`…/#invite=<code>`, `POST api/v1/guests/invite`) that works once, for 7
days; making a new one cancels the unused old one. Opening it needs no
account: it creates the next guest account in the inviter's household
(`POST api/v1/auth/invite`, rate-limited like logging in), logs that
device in, and asks for the name; the same dialog shows that person's new
personal link once, with "Copy link", since it is the only way in from
another device. The invite is then used up, the inviter's button goes
away, and the invited person cannot invite anyone. An invite link stops
working when the inviter is deleted, leaves the household, or the
household is full. Only hashes of invite codes are stored.

**Account mode** differs from guest mode in these ways:

- The checklist is the household's subset of one shared catalogue. There
  is no edit mode: "Edit product list" (in the "Product list" card) opens
  a dialog that does everything. Unticking a product there removes it
  from the household's products on "Save"; it stays in the shared
  catalogue and can be ticked again later.
- At the end of that dialog, "Add a product that is not on the list"
  opens the add-product form. It adds the shared product when one has the
  same name in any language; otherwise it creates a product only this
  household sees until the admin reviews it ("Only you see it until it is
  reviewed"). The product is added at once and shows ticked in the
  dialog, so "Save" keeps it.
- The dialog lists every product the household can have, by category.
  Each category heading
  folds or unfolds it and shows how many of its products are chosen ("6
  of 12"); "Fold all" / "Show all" does every category at once. It opens
  with everything unfolded, and a search shows every match unfolded. Its "Select categories
  and groups of products" button opens a second view with "Leave out meat
  and fish" / "Leave out animal products" (by product tags) and one
  checkbox per category ("6 of 12"; half-ticked when only some are
  chosen) that ticks or unticks the whole category. Those changes show at
  once in the chooser and are only stored with its "Save".
- Newly published products are **not highlighted** (owner's request,
  2026-12-25): no message when the app opens and no "New" badge. Nobody
  should have to look through the catalogue; saying a product is enough
  to find it there, add it to the checklist and see it ticked.
- "Use voice to add or delete products from the list" in "Edit product
  list" (speech to text, first step of voice in docs/NEXT_STAGES_PLAN.md): tap to record, tap "End message" (or the small red trash can, "Discard message", to throw the recording away: "Message discarded.") (it
  also stops after 30 seconds); "Listening… (25 s left)", then "Turning it
  into text…", then "You said: …", then "Working out what to change…" and
  **suggested changes to the list** (below). Nothing is ticked or chosen
  from them yet: "Suggestions only: nothing on your list has changed." The recording goes as base64 JSON to
  `POST api/v1/voice/transcribe` (`{ audio, language }`, at most 700 KB,
  WebM/Opus or MP4/AAC), which runs Whisper on Cloudflare Workers AI
  (`@cf/openai/whisper-large-v3-turbo`) with the interface language and
  the checklist's product names as a hint, and answers `{ text }`. Audio
  and text are not stored or logged. 30 recordings per person per day;
  `VOICE_ENABLED = "false"` on the Worker switches it off. Messages for no
  microphone, a refused microphone, nothing heard and the daily limit.
- Suggested changes (second step of voice): the text goes to
  `POST api/v1/voice/interpret` (`{ text, language }`, at most 500
  characters), which asks Claude (`VOICE_MODEL`, default
  `claude-opus-5-5`, low effort, structured JSON output, refusal
  fallback) to match it against the household's checklist first, then the
  central catalogue, and to name a new product (with a category) only if
  nothing fits. Plain
  code (`checkProposal` in `js/voice.js`) then checks every line against
  the real products and list: unknown products become "not sure" (or "new
  product" when Claude named one), kinds the product does not have are
  dropped, quantities are clamped to 1–99, comments cut to 80 characters,
  and a line said twice keeps the later request. Lines, each with a
  symbol: `+ Add 2 × Milk (brick), whole` (plus "From the shared
  catalogue: it would join your products too." when it is not in the
  checklist), `✎ Change 2 × Yogurt to 3 × Yogurt`, `− Remove Bread`,
  `✨ New product: Oat milk` ("It is not in the catalogue yet."),
  `✓ Already on the list: …`, `? Not sure what "kale chips" means` with a
  reason. 30 per person per day, counted apart from recordings. Without
  the `ANTHROPIC_API_KEY` secret the text still shows, with "Suggestions
  are not set up on the server yet." Logs hold model, tokens and timing,
  never the text.
- Kinds and comments by voice (owner's requests, 2026-12-22 and
  2026-12-23): each kind, and each comment, is a line of its own. "Normal garbage bags and two compost ones" adds two. "Add skimmed
  milk" with whole milk on the list adds a second line; "change the whole
  milk to skimmed" turns one into the other (and joins them, adding the
  quantities, when both are there). **"Add" never changes a line that says
  something else**: "add normal bin bags" with `Bin bags (organic)`, or
  plain `Bin bags`, on the list adds a line. "Add milk" with whole milk on
  the list is already there. Claude sees the lines of the list numbered and
  says which one a change or a removal is about. "Remove the skimmed milk" takes off that line,
  "remove the milk" proposes every kind. A change that does not say which
  of several lines it is about becomes "not sure" ("Milk is on the list
  more than once. Say which one.").
- Phrase check: `npm run voice-check` in `server/` (or the Alpha workflow's
  `voice-check`) says about 20 phrases in the three languages to the real
  Claude with the shared catalogue, and compares the list each one leaves
  with the one expected (`server/test/phrases/phrases.js`). Run it before
  merging a change to voice.
- **Voice first** (owner's request, 2026-12-12): with an account, a big
  "Use voice to add, change or remove items" button opens the page, above
  the search box. The first tap asks the browser for the microphone (its
  permission prompt; "Allow the microphone when your browser asks." is
  shown meanwhile). If the person says no: "The microphone was not
  allowed. Tap the button again and choose “Allow”." If the browser
  remembers a refusal (the site's permission is "denied"), tapping cannot
  bring the prompt back, so it says to allow it in the site settings
  instead. Other messages: no microphone found, the microphone busy in
  another app, and a general one. The microphone request is made at once
  on the tap, before anything else is awaited: Safari on iPhone only
  shows its prompt while the tap is being handled. A browser that cannot
  record (such as some apps' built-in browsers) says to open the link in
  Safari or Chrome. On iPhone and iPad a refused microphone often comes
  without any question (the app's switch in Settings › Apps, or Safari's
  "aA" › Website Settings › Microphone; in Chrome, Firefox or Edge, the
  icon left of the address › Permissions), so the message gives those two
  steps for the app in use; an app's built-in browser is
  told to open the link in Safari. Every microphone error adds a
  "Details:" line with the error name, the permission state and the
  browser (e.g. "NotAllowedError · prompt · Safari, iPhone"), to pass on
  when the message is not enough.
- "Use voice to add, change or remove items" (the voice-first button
  above; third step of voice): the same recording, "You said: …" and suggested
  changes, each with a ticked checkbox to leave it out, then **"Apply
  changes"**. Applying ticks added products with the quantity, kind and
  comment said, changes the ones already ticked and unticks removed ones.
  It also clears the search and closes the open categories, so the ticked
  products are what shows.
  A product that is not in the household's checklist joins it first, the
  same way "Edit product list" adds it: one from the central catalogue
  with `POST checklist/:productId`, a new one with `POST products` (a
  suggestion only this household sees until the admin reviews it, in the
  category Claude proposed, or "Other"). Afterwards: "Done. Changes made:
  2." Lines that only inform ("Already on the list", "Not sure") change
  nothing. "Use voice" in "Edit product list" still only shows its
  suggestions.
- **"That's not what I meant"** (owner's request, 2026-12-23): under every
  answer of both voice boxes, a quiet button to say it was misunderstood.
  It stays after "Apply changes", since a mistake is often only seen on
  the list, and goes away with the next recording. It opens a short form,
  all optional: what went wrong ("It did not hear my words right" or "It
  heard me, but suggested the wrong changes") and what the person meant
  (300 characters). `POST voice/feedback` (`{ requestId, reason, meant }`)
  adds it to that request's entry in the voice log, only for the person
  who made it; `requestId` comes with the answers of `voice/transcribe`
  and `voice/interpret`. The report changes nothing on the list, and
  nothing is learnt from it automatically: the owner reads it (Logs →
  Voice).
- Ticks, quantities, variants and comments are saved on the device first
  and sent to the server; changes made offline are sent when the
  connection is back. Per item the newest change wins.
- People who share a list see each other's ticks within 30 seconds (or at
  once when the app comes back to the screen), with the initial of who
  ticked it next to the name.
- Languages and grouping are saved per person (open categories only last for the visit).
- "Restore defaults" is hidden. Import sends the file to the server, which
  keeps known products and turns unknown ones into suggestions.
- The first time someone logs in on a device with guest data, the app
  offers to bring those products and ticks into the account.

**Account card** (below "Product list"): who is logged in and with whom the
list is shared; Share my list (a link that works once
within 48 hours; opening it while logged in asks to join); Stop sharing
(keeps a copy of the products, with an empty list); My devices (log out
another device); Admin page (owner only); Export my data; Log out; Delete
my account.

**Admin page** (`admin.html`, owner only): add a person (own list, or
sharing someone's list) or a guest (above) and get their link with "Copy" and "Send via
WhatsApp"; new link or delete per person; review suggested products (add
translations, category, tags, starter flag, variants; "Publish for
everyone" needs all three names; or merge into an existing product); search
and edit shared products; add tags.

**Proposals from Claude** (on the admin page; docs/CATALOGUE_AGENTS_PLAN.md).
Two catalogue agents, both started only by the admin (never on a
schedule), using Claude Opus 5.5:

- *Promote*: "Ask Claude" on a suggested product, or "Ask Claude about all
  waiting products" (up to 10 at a time, those without a pending
  proposal). For each product Claude proposes one of: publish it (names in
  English, Catalan and Spanish, category, kinds, tags; shown as filled-in
  fields that can be changed before "Approve and publish"), merge it into
  a shared product, merge it into a shared product **as a kind** (the
  product gets that variant if it lacks it, and list items keep it), or
  "not sure" (only "Dismiss").
- *Review*: "Review with Claude" on the whole shared catalogue or one
  category. Claude proposes merges of duplicates (also as a kind), fixes
  ("Fix …": names, category, kinds, tags, shown as before → after lines
  and editable fields), and things to look at (only "Dismiss"). A
  proposal the admin rejected is not offered again, and Claude is told
  about it (with the admin's note).

Either agent may also suggest a **new category** (created just before
"Other") or a **new tag**, with the products that belong in it; the names
can be changed before "Approve and create". Only the admin approves:
nothing changes until then, and every proposal can be rejected. Plain
code checks Claude's answers first: unknown products, categories or merge
targets drop a proposal, unknown tags are left out, a missing language
drops it, a fix that changes nothing is dropped, and a publish with a
name that a shared product already has becomes a low-confidence merge.
Approving is refused when a product changed after Claude looked at it
("ask Claude again"); approving a new category or tag keeps the product's
other proposals valid. The admin page shows the last run and this month's
estimated cost. At most 10 runs a day. Approvals, and the admin's own
edits and merges, are written to an activity log with the values before
and after.

**Logs** (draft of stage 6 of the post-alpha plan). The owner can see what
went wrong, and what voice costs, from the **Logs** section at the bottom
of `admin.html`, in three tabs:

- **Activity**: one sentence per change, newest first, filtered by
  "Accounts" or "Catalogue": account created, new link made, account
  deleted, household joined or left, product suggested, a household's
  suggestion edited, published, edited, merged, category or tag added,
  tag saved, product file imported. A change approved from a Claude
  proposal says "(proposed by Claude)". A deleted person shows as
  "deleted account". "Load older" shows 50 more. Kept a year
  (`auditLog`).
- **Errors**: server errors (500s and a failed database connection) and
  errors the app did not catch on someone's phone, grouped by message and
  place: "TypeError … · sync.js:42", "3 times, last …", app or server,
  version, device and who saw it. Kept 30 days (`errorLog`). The app
  reports at most 5 different errors per page load
  (`POST logs/client-error`, only with an account), and the server keeps
  at most 10 a day per person.
- **Voice**: each speech-to-text and suggestions request with who, what
  was said, what was suggested, whether it worked, time and estimated
  cost; at the top the
  requests and cost today and this month. A request someone reported with
  "That's not what I meant" shows "Not what they meant", why and what they
  meant; "Only misunderstood" lists just those. Entries are kept 14 days
  (`voiceLogs`); daily totals are kept (`voiceDaily`).

Every API request also writes one JSON line to Cloudflare Workers Logs
(route pattern, status, milliseconds, the first 8 characters of the user
id, error code), visible in the Cloudflare dashboard for 7 days. What was
said to voice never goes there.

No log holds a personal link, session token, link code or API key: every
text goes through one function that hides them (`server/src/log.js`), and
a test checks it. "Export my data" includes the person's own activity
entries. The welcome screen's privacy note says what is logged and for
how long.
