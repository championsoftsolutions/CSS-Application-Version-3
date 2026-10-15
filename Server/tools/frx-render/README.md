# FrxRender — FastReport printing inside CSS Server (no ReportServer)

A small .NET **command-line** program (not a service). By default the Node server
keeps it running as a child process (`FrxRender --serve`, "warm" mode) and sends it
one request per Print — no .NET start-up per print, and compiled report scripts stay
cached, so repeated prints are fast. `FRX_WARM=off` = start it once per print instead.

```
css-app  Print ─▶ Node /api/app-users/:app/report/print ─▶ FrxRender.exe ─▶ PDF ─▶ css-app preview
```

## Build (once, on any Windows PC with the .NET 8 SDK)

1. Install the .NET 8 SDK: https://dotnet.microsoft.com/download/dotnet/8.0
2. Double-click `build.bat` (or run it in this folder).
3. Result: `tools/frx-render/publish/FrxRender.exe` (self-contained — the server
   does **not** need .NET installed).

Copy the whole `publish` folder to the server at
`<Server folder>/tools/frx-render/publish/` (or set `FRX_RENDERER` to its path).

## Server `.env`

| Setting | Default | Meaning |
|---|---|---|
| `REPORT_FRX_DIR` | — (required) | Folder with `<app>/<form>/<name>.frx` |
| `REPORT_ENGINE` | `local` | `local` = FrxRender. `server` = old external ReportServer (`REPORT_SERVER`) |
| `FRX_RENDERER` | `<APP_ROOT>/tools/frx-render/publish/FrxRender.exe` | Renderer path |
| `FRX_DB_OVERRIDE` | `on` | Point the .frx connections of the app's database type (postgres / oracle / mssql) at this app's database (from `databases.json`, same user and schema as the Node pool). `off` = use the connection saved in the .frx |
| `FRX_TIMEOUT_MS` | `60000` | Kill a render after this time |
| `FRX_MAX_PARALLEL` | `2` | Renders at the same time = number of warm workers (others wait) |
| `FRX_WARM` | `on` | `off` = one process per print (slower, uses no memory while idle) |
| `FRX_IDLE_MIN` | `10` | Stop a warm worker after this many idle minutes (~100 MB each) |
| `FRX_WORKER_MAX_JOBS` | `300` | Restart a warm worker after this many prints |
| `FRX_PREWARM` | off | `on` = start one worker when the Node server starts, so even the first print is fast |
| `FRX_OUTPUT` | `pdf` | `pdf` = PdfSimple (pages as images). `html` = HTML export: real, selectable text; css-app shows it with a **Print / Save as PDF** bar (browser print gives a text PDF) |
| (per report) | — | css-dev → Print → FastReport → **Output** column: Default / PDF / HTML. Stored in `<app>/<form>/_settings.json`; overrides `FRX_OUTPUT` for that report |
| `FRX_DESIGN_CONNECTION` | `app` | Designer download (Open in Designer / Download) fills **empty** connection strings: `app` = this app's DB user from `databases.json`, a connection string = use that for all apps, `off` = leave empty |
| `FRX_DEBUG` | off | `on` = log every query's parameters and row counts to the Node console |

## Report parameters passed to every .frx

| Parameter | Value |
|---|---|
| `recordid` | current record id |
| `appname` | app (e.g. Garment) |
| `screen` | form name (e.g. fplan) |
| `param` | whole form data as a JSON string |
| every header field of the form (e.g. `docid`, `buyer`, `totordqty`) | its value. Created automatically if the report does not define it; grid rows are only in `param` |

In the Designer use them in SQL, e.g. `WHERE recid = @recordid` with a query
parameter whose expression is `[recordid]`.

With PM2 cluster mode every Node process has its own warm workers
(Node processes × `FRX_MAX_PARALLEL`). A crashed or timed-out worker is restarted
on the next print. An old `FrxRender.exe` without `--serve` is detected and the
server falls back to one process per print automatically.

## Test on the command line

```
publish\FrxRender.exe --report "D:\Reports\Garment\fplan\Test.frx" --out "%TEMP%\t.pdf" < options.json
```
`options.json`: `{ "parameters": { "recordid": 1 } }` (connection optional).
Errors are printed to the console (and to the Node log on print).

## Notes

- `FRX_OUTPUT=pdf`: FastReport **PdfSimple** export (free). Pages are exported as
  images: correct look, but text is not selectable and files are larger.
  Full PDF export needs the commercial FastReport .NET.
- `FRX_OUTPUT=html`: FastReport HTML export (free), one self-contained file with
  embedded pictures and page breaks. Browser print → Margins **None**,
  **Background graphics** on → text PDF. Very complex layouts may differ slightly
  from the PDF output; compare per report.
- Connectors included: **PostgreSQL, Oracle (ODP.NET Managed), MS SQL**. With
  `FRX_DB_OVERRIDE=on`, only the connections of the app's own database type are
  re-pointed (from `databases.json`); other connections keep what the .frx has.
- Query parameter syntax differs per database (inside the Designer's SQL):
  PostgreSQL `@docid`, MS SQL `@docid`, Oracle `:docid`.