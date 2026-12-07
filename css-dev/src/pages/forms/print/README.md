# Visual Print Designer — CSS Platform V3

Build form prints (order sheets, DCs, bundle tickets…) by drag and drop in **css-dev**;
**css-app** renders them in the browser — no report server, no .NET, no FastReport licence.

- **Where:** css-dev → Forms → open a form → **Print** tab → **Visual Designer** sub-tab
  (the other sub-tab, *FastReport (.frx)*, manages classic FastReport files).
- **Saved with the form:** designs live in the form JSON as `printDesigns[]`.
  Press the form designer's **Save** after changing a design.
- **Printed from css-app:** open a *saved* record → **Print** menu → the design's caption.
- **One form, many designs:** *Order Sheet*, *Bundle Ticket*, *PO Copy* … each is a Print menu entry.

| Building block | Used for |
| --- | --- |
| Header / Footer bands | Free-positioned text, fields, images, lines, boxes, QR codes, barcodes |
| Detail tables (List) | Rows of a grid DC, a pop-up grid or a SQL — totals, paging, blank rows |
| Cross-tab tables | Matrix: rows × distinct column values (e.g. Color × Size) with sums |
| SQL queries | Extra data (company address, size break-up) by `:recordid` / `:docid` |
| Labels mode | One label per row, many per page (bundle tickets, stickers) |
| Watermark, Page stamp | DRAFT / COPY, and *Page 1 of 3 · Printed by · Printed at* on every page |

## Contents

1. [The designer screen](#1-the-designer-screen)
2. [Page setup](#2-page-setup)
3. [Elements](#3-elements)
4. [Placeholders](#4-placeholders)
5. [Detail tables (List)](#5-detail-tables-list)
6. [Cross-tab (matrix) tables](#6-cross-tab-matrix-tables)
7. [SQL queries](#7-sql-queries)
8. [Labels mode](#8-labels-mode-bundle-tickets-stickers)
9. [Watermark and page stamp](#9-watermark-and-page-stamp)
10. [Export / Import](#10-export--import)
11. [Printing in css-app](#11-printing-in-css-app)
12. [Worked examples](#12-worked-examples)
13. [Troubleshooting](#13-troubleshooting)
14. [Developer notes](#14-developer-notes)

---

## 1. The designer screen

| Area | What is there |
| --- | --- |
| **Toolbar** | Design picker, **+ New**, **Duplicate**, **⤓ Export…**, **⤒ Import…**, **Delete**, **Zoom**, **👁 Preview** |
| **Left panel** | *Add to Header / Footer / Label*: Text, Image, Line, Box, QR code, Barcode · *Header fields* (drag or click) · *Row fields* (labels mode) · *Detail tables* (+ Add table…, column ticks) · *SQL* (+ Add SQL) |
| **Canvas** | The page at real size (mm): HEADER band, TABLE blocks, FOOTER band (or one LABEL in labels mode). Click to select, drag to move, drag corners/edges to resize |
| **Right panel** | Properties of the selection: an element, a table, a SQL — or click an empty part of the page for the **Page** panel (layout, page stamp, watermark, size, margins, font, bands) |

- **Keyboard:** Delete removes the selection · arrows move it 1 mm (Shift = 5 mm) · Ctrl+D duplicates it ·
  Ctrl+A selects every element of the band · Esc clears a multi-selection.

### Selecting several elements (align, distribute, same size)

- **Ctrl or Shift + click** adds / removes an element; **drag on an empty part of the band** draws a
  selection box (hold Shift to add to the selection); **Ctrl+A** selects the whole band.
- The element clicked last has the dark outline — *same size* copies it.
- Drag any selected element (or use the arrow keys) to move them all; Delete removes them all.
- The right panel shows **N selected** with:

| Tool | Does |
| --- | --- |
| Align ⇤ ↔ ⇥ | Left edges · horizontal centres · right edges (to the selection's edges) |
| Align ⤒ ↕ ⤓ | Top edges · vertical middles · bottom edges |
| Distribute ⇹ Across / ⇳ Down | Equal gaps between 3 or more elements (first and last stay) |
| Same size Width / Height / Both | Copies the size of the element clicked last |
| Value / text style, Label style | Font size, bold, italic, colour, alignment for all selected text & field elements |

**Example — line up header fields:** Ctrl+click *Company* and *Entry Date* → **⇤** (same X);
drag a box around *Fin. year* and *Order No* → **⤒** (same Y) → arrow keys to nudge both.
- **Preview** opens the design with sample data (and the real results of SQL you have tested) in a new window.
- **Save** is the form designer's Save button — the Print tab has no separate save.

## 2. Page setup

Click an empty part of the page to open the Page panel. Set size, orientation, margins and bands
before placing elements.

| Setting | Options | Notes |
| --- | --- | --- |
| Size | A4, A5, A3, Letter, Legal, **Custom…** | Custom: W × H in mm (30–1200), **⇄ Rotate**, presets ½ A4, 4×6 in label, Tag 50×75, Sticker 100×50, Thermal 80 mm, Envelope DL |
| Orientation | Portrait / Landscape | Not shown for Custom (use Rotate) |
| Margins (mm) | top / right / bottom / left | Content width = page width − left − right (A4 portrait, 10 mm → 190 mm) |
| Default font | family + size (pt) | Elements inherit it unless they set their own |
| Header height (mm) | + *Repeat header on every page* | |
| Footer height (mm) | + *Repeat footer on every page* | Off = printed once, after the tables |

When the page gets smaller (size, orientation or margins), elements and tables are moved and narrowed
automatically to stay on the page; side-by-side tables shrink together.

**Example — half-A4 delivery slip:** Size = Custom → **½ A4** (210 × 148.5) → margins 8 / 8 / 8 / 8 →
header 28 mm → footer 15 mm.

## 3. Elements

Every element has X, Y, W, H in mm plus font, bold / italic / underline, colour, alignment, border and fill.

| Element | Add it with | Key properties | Example |
| --- | --- | --- | --- |
| Text | **T Text** | Text with `{{placeholders}}` | `Order Entry` · `Date : {{docdate\|date}}` |
| Field | Drag or click a field in *Header fields* | Field, label, label width, format, optional **option column** | Label *Buyer*, field `buyername` |
| Image | **🖼 Image** | **Upload** (stored in the design) or **From field (path)** | Company logo · `garimage` |
| Line | **― H Line** / **│ V Line** | Horizontal / Vertical (switching swaps W and H), thickness, colour, Solid / Dashed / Dotted, **↔ Full width** / **↕ Full height** of the band | Signature line · column divider in the header |
| Box | **▭ Box** | Border, fill | Frame around an address block |
| QR code | **▦ QR code** | Value with `{{…}}`, error correction L/M/Q/H, colour | `{{docid}}` · `https://erp/o/{{recid}}` |
| Barcode | **║ Barcode** | Code 128 value with `{{…}}`, text under bars, text size | `{{docid}}` |

- **Field — label and value styled separately:** with *Show label* on, the panel has **Label style**
  (size, bold, italic, underline, colour, alignment, *Hide ":"*) and **Value style** (the element's style).
  **Same as value** removes the label's own style. Example: label grey 8 pt, value bold 10 pt.
- **Field + list (Select) fields:** *Column of the selected option* prints another column of that
  option's SQL row — e.g. field `ename`, column `add1` prints the exporter's address line 1.
- **Image from a path:** *From field (path)* + a field such as `garimage`, or type `q1.imgpath`.
  Server paths (`/api/app-users/…/image/…jpg`), full URLs and `data:` images work.
  In a table, set a column's format to **Image**.
- **Formats** (fields and table columns): Text, Number 0 / 2 / 3 decimals, Amount (Indian grouping),
  Date (dd-mm-yyyy), Amount in words, Image.

**Example — header of an order sheet (A4, content 190 mm):**

| Element | X | Y | W | H | Content |
| --- | --- | --- | --- | --- | --- |
| Text, 16 pt bold, centre | 0 | 2 | 190 | 10 | `Order Entry` |
| Field | 2 | 14 | 90 | 6 | Company = `company` |
| Field | 100 | 14 | 90 | 6 | Fin. year = `finyear` |
| Field, format Date | 2 | 22 | 90 | 6 | Entry Date = `docdate` |
| Field | 100 | 22 | 90 | 6 | Order No = `docid` |
| QR code | 172 | 2 | 16 | 16 | `{{docid}}` |

## 4. Placeholders

Any text, QR / barcode value, table title, watermark or page stamp can contain `{{…}}`.

| Placeholder | Prints | Example output |
| --- | --- | --- |
| `{{docid}}` | A header field (Select → its label) | CSS/26-27/E/08 |
| `{{docdate\|date}}` | With a format: `date`, `number0`, `number2`, `number3`, `amount`, `words`, `text` | 29-08-2026 |
| `{{netamount\|words}}` | Amount in words (Indian: Lakh, Crore) | Six Lakh Twenty Thousand Only |
| `{{ename.add1}}` | A column of the chosen option of a Select field | 12, Gandhi Road |
| `{{q1.companyname}}` | A column of the FIRST row of SQL `q1` | CHAMPIONS SOFT SOLUTIONS |
| `{{sum:qty\|number3}}` | Sum of a column of the first table that has it | 4,880.000 |
| `{{sum:dc5.kgs}}` | Sum of a column of a specific table / DC | 987 |
| `{{count}}` · `{{count:dc5}}` | Rows of the first table · of dc5 | 4 |
| `{{today}}` | Today's date | 27-09-2026 |
| `{{datetime}}` | Date and time now (24-hour) | 27-09-2026 14:35 |
| `{{time}}` | Time now (24-hour) | 14:35 |
| `{{printedBy}}` · `{{printedAt}}` | Logged-in user · print date and time | admin · 27-09-2026 16:00 |
| `{{page}}` · `{{pages}}` | Page number · total pages — **page stamp only** | 1 · 3 |
| `{{$label}}` | Running label number — labels mode | 17 |

In labels mode `{{field}}` reads the label's row first, then the header — so `{{bundleno}}` and
`{{iono}}` both work on a bundle ticket.

## 5. Detail tables (List)

A list table prints one line per row of a grid DC, a pop-up grid or a SQL. A design can hold several:
one after another, side by side, or inside the footer.

**Add a table:** left panel → *Detail tables* → **+ Add table…** → pick a grid (pop-up grids are
marked *pop-up*; a tested SQL appears as *SQL: q1*). Tick columns under *Columns of table N*.

**On the canvas**

- Drag the border between two column headers to resize them (the pair keeps its total width).
- Drag a column header onto another to reorder columns.
- Drag the **⠿ TABLE N** label onto another table to reorder tables.
- Drag a table's right edge to change its width.

**Table properties (right panel)**

| Property | Meaning |
| --- | --- |
| List / Cross-tab | Table type (see section 6) |
| Print in | **Body** (default) · Footer — above the footer fields · Footer — below them · Footer — beside them (one row) · **Footer — at a position (X, Y)**: drag the table's box in the footer band (use this when footer lines/fields span the full width, e.g. Tax Details left of the totals) |
| Title above the table | e.g. `STYLEWISE ORDER QTY DETAILS` or `Yarn for {{docid}}`; size, bold |
| Table width (mm), ↔ Fill | Default = full content width |
| Beside the previous table | Same row as the table before it; *Space on the left* = gap |
| Space above (mm) | Gap above the table |
| Borders | All · Rows · None |
| Font size, Row height, Header colour | Per table |
| Start a new page before this table | Body tables after the first: the table and everything below it starts on a new page (sections of a multi-page document) |
| Rows per page | 0 = as many as fit; N = page break after every N rows. Shows ✓ Fits or *Too tall by ≈ N mm* with **Use N rows** / **Use row height X mm** |
| Fill the last page with blank rows | Pads to N rows; lines in blank rows: column lines only (default), all lines, none |
| Total at the end of every page | Page Total row (label editable); the grand total stays on the last page |
| Serial no. column · Totals row · Total label | S.No, Σ per column |
| Skip empty rows | Leaves out rows whose columns are all empty |
| Hide the whole table when it has no records | Default on: no title, no header, no blank rows for an empty grid |
| Columns | Caption, width, alignment, format (incl. Image), Σ total; **Fit to table** rescales widths |

When a table breaks across pages, its column header repeats on the next page and each page part is
closed with a bottom line.

**Example — order details, 14 per page on A4:** table dc2, columns Style No, Size Template,
Po Number, PO Date (Date), Dest Country, Dest Port; Serial on; row height 14 mm; Rows per page 14;
Fill blank rows, column lines only.

## 6. Cross-tab (matrix) tables

A cross-tab turns rows such as *style · colour · size · qty* into a matrix: one line per style/colour,
one column per size, sums in the cells, totals at the right and bottom — like FastReport's Matrix.

**Make one:** add a table (usually the size pop-up grid or a SQL) → right panel
**List / Cross-tab (matrix)** → **Cross-tab**.

| Setting | Meaning | Order Sheet example |
| --- | --- | --- |
| Rows | One line per distinct combination; several fields allowed, each with caption and width (mm) | Style (22), Color (22) |
| Row order | As in the data · A → Z | As in the data |
| Column field | One column per distinct value | Size (`gsize`) |
| Caption above the columns | Optional heading over the value columns | SIZES |
| Column order | As in the data · A→Z · Z→A · **By a sequence field** | By `sno` (size template order) → S, M, L, XL, XXL |
| Values | Field + caption + Sum / Count / Average / Min / Max + format; two or more are stacked in each row | Order Qty (`sordqty`, Sum), Production Qty (`sprodqty`, Sum) |
| Total column / Grand total rows | Totals at the right / bottom, captions editable | Total · Grand Total |
| Widths | Column width, value-caption width, total width (mm) | 12 · 24 · 16 |

Result for one order (Order Qty over Production Qty in each row):

| Style | Color | | S | M | L | XL | XXL | Total |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| CSS123 | BLACK | Order Qty | 260 | 390 | 520 | 650 | 780 | 2,600 |
| | | Production Qty | 270 | 406 | 541 | 676 | 811 | 2,704 |
| Grand Total | | Order Qty | 610 | 915 | 1,220 | 1,525 | 1,830 | 6,100 |

If the columns add up to more than the table width, the font shrinks (down to 55 %) and numbers never
wrap — keep column widths close to the table width, or use Landscape. Cross-tabs do not use
*Rows per page*.

## 7. SQL queries

A design can run its own SELECT statements. The first row feeds `{{q1.column}}`; all rows can feed a
table, a cross-tab or labels.

1. Left panel → *SQL* → **+ Add SQL** (name `q1`, or rename: `company`, `sizes` …).
2. Write a SELECT (only SELECT is allowed; it runs in the app's own database — Oracle syntax for Oracle apps).
3. Parameters: `:recordid` = the printed record's id, or any header field (`:docid`, `:ename` …).
   A list field sends its **id** first and, if that returns no rows, its **text**. App variables work too (`:username`).
4. Type test values → **▶ Test** → columns and the first rows appear.
5. Use it: click a column to add `{{q1.col}}`, **＋ Add all rows as a table**, choose it in
   *+ Add table…*, or as the label source.

Exporter address:

```sql
select companyname, add1, add2, add3, pincode
from company
where companyid = :ename
```

Text: `{{q1.companyname}}` / `{{q1.add1}}, {{q1.add2}}` / `{{q1.add3}} - {{q1.pincode}}`.

Rows of this order only:

```sql
select o.subkeydc2, o.ponum, o.podate, o.nofpcs
from ordstyle o
where o.ordmasid = :recordid
```

If a SQL returns nothing at print time, the preview says so and lists the values it ran with
(`:iono = …`; `NULL` = no such field).

## 8. Labels mode (bundle tickets, stickers)

One small label per data row, many per page — design ONE label and it is repeated.

1. Page panel → *Layout* → **Labels (one per row)**.
2. **One label per row of** → a grid or a SQL (**＋ New SQL for labels** creates one; test it so its
   columns appear under *Row fields*).
3. Label size: Width / Height (mm), **Across**, gaps ↔ ↕, **↔ Fit N across**
   (the canvas shows e.g. *4 across × 3 down = 12 per page*).
4. **Copies** (same for every row) or **Copies from a row field** (e.g. number of bundles);
   a column the rows do not have is ignored (1 copy).
5. Cut lines: Dashed · Solid · None.
6. Design the label: QR code, text, row fields (click or drag), header fields.

**Bundle ticket — A4 landscape, 4 × 3 = 12 per page** (label 67.5 × 50 mm, margins 6 / 8 / 6 / 8):

| Element | X | Y | W | H | Content |
| --- | --- | --- | --- | --- | --- |
| QR code | 24.5 | 1.5 | 18 | 18 | `{{barcode}}` |
| Text, bold, centre | 0 | 19.5 | 67.5 | 4 | `{{barcode}}` |
| Text + text | 3 / 21 | 23.5 | 19 / 44 | 4 | `IONO` · `: {{iono}}` (header field) |
| Text + text | 3 / 21 | 27.3 | 19 / 44 | 4 | `STYLE NO` · `: {{styleno}}` |
| Text + text | 3 / 21 | 31.1 | 19 / 44 | 4 | `STYLE DESC` · `: {{stydesc}}` |
| Text + text | 3 / 21 | 34.9 | 19 / 44 | 4 | `BUNDLE NO` · `: {{bundleno}}` |
| Text ×2 | 3 / 21 / 37 | 38.7 | — | 4 | `NO OF PCS : {{pcs}}` · `SIZE : {{size}}` |
| Text + text | 3 / 21 | 42.5 | 19 / 44 | 4 | `COMBO` · `: {{combo}}` |
| Text + text | 3 / 21 | 46.1 | 19 / 44 | 4 | `LOTNO` · `: {{lotno}}` |

For a thermal label printer use a **Custom** page the size of one label (e.g. 67.5 × 50 mm) with Across = 1.

## 9. Watermark and page stamp

Both are in the Page panel and print on every page.

**Watermark** — *Print a watermark on every page*: Text (`DRAFT`, `COPY`, `{{status}}`) or Image
(upload, width % of page); size, colour, opacity (default 12 %), angle (default −35°).

**Page stamp** — *Page no. / printed date & user on every page*:

| Slot | Default |
| --- | --- |
| Left | `Printed by {{printedBy}}` |
| Centre | `Page {{page}} of {{pages}}` |
| Right | `{{printedAt}}` |

Bottom or Top, size, colour; any field may be added (`{{docid}} — Page {{page}}/{{pages}}`).
The stamp prints in the page margin on that side — keep it 7–8 mm or more (**set margin to 8 mm**).
Page numbers appear in the print preview / PDF, not in the on-screen preview; Chrome/Edge 131+.

## 10. Export / Import

- **⤓ Export… → This design** → `<form>_<design>.print.json`; **All designs** → `<form>_print_designs.json`.
  The file holds everything (page, bands, tables, cross-tabs, SQL, labels, watermark, page stamp, uploaded images).
- **⤒ Import…** accepts an exported file, a form JSON (`printDesigns`), an array or one design.
  Designs are **added** with new ids; a clashing name gets `_2`, `_3`.
- From another form, missing grids / label sources / fields are listed (e.g. *table dc7, label source dc9,
  field buyername*) — fix them in the designer, then **Save**.

Example: export *Order Sheet* from **Garment** (PostgreSQL) → import into **GarmentORA** → check SQL
for Oracle syntax → Save.

## 11. Printing in css-app

Open a **saved** record → **Print** → the design's caption (a *Preparing print…* bar shows while data and SQL load).

- **Print Preview** opens inside the app; **↗ Open in new tab** moves it to a browser tab;
  **Always open in new tab** (tick) opens every later print directly in a new tab.
- **Print / Save as PDF** opens the browser's print dialog.

Chrome print dialog (set once; Chrome remembers):

| Setting | Value | Why |
| --- | --- | --- |
| Margins | **Default** | Uses the design's margins; Minimum/Custom adds margins, shrinks the page, can add a page |
| Scale | Default (100) | Keeps sizes in mm |
| Headers and footers | Off | The browser's own URL/date line — use the page stamp |
| Background graphics | On | Table header colours, watermark images |
| Paper size | The design's size | For Custom sizes choose the same paper / label size |

### Printing from a form action (button / event)

Prints can also be started by a form action — e.g. a **Print Order** button, or right after Save.

**Without code — Print command:** css-dev → form → **Actions** → select the action → Commands **+** → **Print**.

| Setting | Options |
| --- | --- |
| What to print | **Auto** (a Visual design with that name/caption, else the .frx) · **Visual Designer** · **FastReport (.frx)** |
| Name | Pick a 🎨 design or 📄 .frx from the list, or type it; `{field}` is replaced by a field's value (e.g. `{printname}`) |
| How | **Preview** (window in the app) · **New tab** · **Direct print** (browser print dialog at once) |

**In a Script command:**

```js
print('Order Entry')                    // design named/captioned "Order Entry", else Order Entry.frx
print('Test_FReport', true)             // old form: true = direct print
printDesign('Order Entry', 'tab')       // Visual design only, in a new tab
printReport('Test_FReport', 'silent')   // FastReport .frx only, straight to the print dialog
if (!isNew) printDesign('Bundle Ticket')
```

FastReport prints use the **saved** record (a message appears for a new record). A new tab needs the action
to start from a click; if the browser blocks the tab, the preview opens in the app instead.

## 12. Worked examples

### A. Order Entry sheet (ordm) — header, style list, size matrix in the footer

1. css-dev → Order Entry → Print → Visual Designer → **+ New**; caption `Order Entry`.
2. Page: A4 portrait, margins 10; header 30 mm, *Repeat header* on; footer 43 mm, repeat off.
3. Header: `Order Entry` (16 pt bold, centre, W 190); fields Company, Fin. year, Entry Date (Date),
   Internal Order No (section 3).
4. **+ Add table… → dc2** (Order Details): Style No, Size Template, Po Number, PO Date, Dest Country,
   Dest Port; Serial on; row height 14; Rows per page 14 (✓ Fits); Fill blank rows, column lines only.
5. **+ Add SQL** `q1` returning ponum, podate, shipdt, country, sizes, sno, ordqty, prodqty for `:docid`;
   test with `CSS/26-27/E/08`.
6. **+ Add table… → SQL: q1** → **Cross-tab**: Rows ponum (10), podate (15), shipdt (15), country (18);
   Column field `sizes`, order *By a sequence field* `sno`; Values Order Qty (`ordqty`, Sum),
   Prod Qty (`prodqty`, Sum); column width 8, caption 12, total 11.
7. That cross-tab: **Print in → Footer — beside the footer fields (one row)**, width 100 mm.
8. Footer fields on the right half (X = 100): Order Qty, Production Qty, Order Qty (PCS),
   Production Qty (PCS), format Number 2.
9. Page stamp on (bottom). **Preview** → **Save**.
10. css-app → Order Entry → open CSS/26-27/E/08 → Print → *Order Entry*.

### B. Fabric Planning (fplan) — address from SQL, two tables side by side

1. SQL `company` (`select companyname, add1, add2, add3, pincode from company where companyid = :ename`);
   header text `{{company.companyname}}` bold, `{{company.add1}}, {{company.add2}}`, `{{company.add3}} - {{company.pincode}}`.
2. **+ Add table… → dc2** Planning Details (Style, Portion, Fabric, GSM, Fabric Qty Σ), full width.
3. **+ Add table… → dc5** Yarn Details: title `YARN DETAILS`, width 93, Counts, Color, Kgs Σ.
4. **+ Add table… → dc4** CAD Details: title `CAD DETAILS`, **Beside the previous table**, width 93, Size, Order Qty Σ, Plan Qty Σ.
5. Footer: `Total Kgs : {{sum:dc5.kgs|number3}}`, signature lines, `Prepared : {{printedBy}}`.
6. Watermark `DRAFT` until the plan is approved.

### C. Bundle ticket — section 8.

## 13. Troubleshooting

| Problem | Cause | Fix |
| --- | --- | --- |
| Design not in css-app's Print menu | Form not saved, or css-app not rebuilt | Save the form in css-dev; rebuild css-app; Ctrl+Shift+R |
| Header (or footer) missing from page 2 onward although *Repeat* is ticked | Browsers repeat a band only up to ≈ ¼ of the page (≈ 72 mm on A4 incl. margin) | Set **Rows per page** on the detail table (then it is printed at every page break), or make the band shorter — the Page panel shows ✓ / ⚠ under the Repeat tick |
| Extra page with only the header | Header + rows × row height + footer taller than the page | *Rows per page* check → **Use N rows** / **Use row height X mm**; shrink the footer |
| Right side of the table cut off | Print dialog Margins not *Default* | Margins: Default |
| Browser URL/date printed | *Headers and footers* ticked | Untick; use the page stamp |
| Table header colour missing | *Background graphics* off | Tick it |
| Table missing | No rows + *Hide the whole table when it has no records* | Expected; untick to print an empty grid |
| "No rows in sql:q1 … :x = NULL" | Parameter has no matching form field | Use an existing field name, or `:recordid` |
| "The label source sql:labels is not a SQL of this design" | SQL renamed / deleted | Layout → One label per row of → pick the SQL (**Use SQL: q1**) |
| "N rows … Copies from a row field is 0" | Copies field is 0 / not a number | *— use Copies above —* or a numeric column |
| Cross-tab text very small | Columns wider than the table | Reduce widths, widen the table, or Landscape |
| Sizes in the wrong order (L, M, S, XL) | Column order A→Z on text | Column order *By a sequence field* (`sno`) |
| `{{ename.add1}}` empty | Option column named differently / option not loaded | Check the field SQL's column name (case-insensitive) |
| Picture from a field not shown | Path not reachable from the browser | Open the path in the browser; `/api/…` gets the server address |
| Print button does nothing after build | Old print files (server CSP blocks inline handlers) | Update both print folders and rebuild |

---

## 14. Developer notes

### Files

| css-dev (`src/pages/forms/print/`) | css-app (`src/form/print/`) | Role |
| --- | --- | --- |
| `PrintDesignerPanel.tsx` | — | The designer UI |
| `printTypes.ts` | `printTypes.ts` | Data model (`IPrintDesign`, tables, cross-tab, labels, stamp, watermark), `normalizeDesign`, `pageDims`, `tableRows`, `labelGrid` |
| `printRender.ts` | `printRender.ts` | Design + data → one self-contained HTML page (`renderPrintHtml`) |
| `printCodes.ts` | `printCodes.ts` | QR (via the `qrcode` package) and Code 128 → SVG |
| — | `designPrint.ts` | Collects the record's data, runs design SQL, `buildDesignHtml` |
| `PrintTab.tsx`, `FrxManagerPanel.tsx`, `makeZip.ts`, `frxHelperFiles.ts` | — | Print tab shell + FastReport (.frx) manager |

**`printTypes.ts`, `printRender.ts`, `printCodes.ts` exist in BOTH projects and must stay identical**
(only the "duplicated in …" comment differs). Change one → copy it to the other; ship both folders together.

### How a print is made (css-app)

1. `FormToolbar` → `buildDesignHtml(svc, design)` (`designPrint.ts`).
2. `buildPrintDataAsync`: header values (Select → label; full option row kept for `{{field.col}}`),
   rows of every table DC and the label source, then each design SQL via `/api/app-users/:app/query`
   (params: `:recordid`, header fields, app variables; list fields id → text retry) →
   `header[q.name]` (first row) + `tables['sql:'+name]` (all rows); `meta` = printedBy / printedAt.
3. `renderPrintHtml(design, data, { imageBase, showClose })` → HTML string → blob URL → iframe modal or new tab.

### Rendering rules worth knowing

- Layout = one `<table class="layout">`: `thead` repeats the header band, `tfoot` the footer band
  (when *repeat*); top/bottom margins are spacer rows; `@page { margin: 0 }` unless the page stamp is on
  (then the stamp side and left/right use real `@page` margins with margin boxes `@bottom-left` …).
- Horizontal positions and widths are **% of the content width** so the page shrinks (never clips) if the
  print dialog adds margins; heights stay in mm.
- Table page breaks: `rowsPerPage` → one `<table>` per chunk with a page break; a repeating `<tfoot>` line
  closes every page fragment.
- No inline event handlers in generated HTML (server CSP has `script-src-attr 'none'`) — buttons get
  listeners from an inline `<script>` block.
- Labels mode renders explicit `.lpage` blocks (grid of labels) per page.

### Adding a feature

1. Add the field to the type in `printTypes.ts` (optional, with a default in `normalizeDesign` if needed —
   old designs must keep printing the same).
2. Render it in `printRender.ts`; add the UI in `PrintDesignerPanel.tsx`.
3. Copy `printTypes.ts` / `printRender.ts` / `printCodes.ts` to css-app; if new data is needed at print
   time, extend `designPrint.ts`.
4. `npx tsc --noEmit -p .` in both projects, `vite build`, test Preview (css-dev) and a real print (css-app).

## Print bundle (several designs → one document)

For a document set such as a *Personal File* (Check List + Appointment Order + Induction …): make one
design per document, then **📦 New bundle** in the toolbar. Add the designs, order them with ↑ ↓.

- The bundle shows up in the form's Print list (and `print('name')` / `printPdf('name')`) like any design.
- Each design starts on a new page; every design keeps its own header, tables, footer and fonts.
- Page size, margins and the page stamp (`Page {{page}} of {{pages}}`, counted over the whole bundle) come from the **first** design.
- Keep the designs on the same paper size / orientation. A watermark prints once per design (not on every page).