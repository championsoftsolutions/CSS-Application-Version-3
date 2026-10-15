// CSS FastReport renderer.
//
// ONE-SHOT (renders one report and exits):
//   FrxRender --report "<path>.frx" --out "<path>.pdf|.html" [--format pdf|html]   < options.json
//
// WARM / SERVE (used by Node; stays running, one JSON request per stdin line):
//   FrxRender --serve
//   request  line:  {"id":"1","report":"...frx","out":"...pdf","format":"pdf","options":{...}}
//   response line:  @@FRX@@{"id":"1","ok":true,"ms":820,"log":"..."}   or  {"id":"1","ok":false,"error":"..."}
//   Only lines starting with @@FRX@@ are protocol; anything else on stdout is ignored by Node.
//   Compiled report scripts stay cached in this process → repeated prints are much faster.
//
// options JSON (both modes):
//   {
//     "connection": { "kind": "postgres" | "oracle" | "mssql", "value": "<connection string>" },  // optional
//                   (a plain string is treated as postgres, for older Node versions)
//     "parameters": { "recordid": 12, "appname": "Garment", "screen": "fplan", "param": "{...}", ... },
//     "debug": true   // optional: parameters + row counts in the log
//   }
//   pdf    = PdfSimple export (pages as images, free)
//   html   = HTML export (real text, pictures embedded, one file, page breaks for printing)
//   schema = no printing: fill the Columns of data sources that have none (asks the database),
//            then SAVE the report to --out (used after converting Axpert .fr3 reports).
//            The connection string given in options is NOT saved into the file.
using System.Diagnostics;
using System.Globalization;
using System.Text;
using System.Text.Json;
using FastReport;
using FastReport.Data;
using FastReport.Export.PdfSimple;
using FastReport.Export.Html;
using FastReport.Utils;

internal static class Program
{
    private const string Tag = "@@FRX@@";

    private static int Main(string[] args)
    {
        RegisteredObjects.AddConnection(typeof(PostgresDataConnection));
        RegisteredObjects.AddConnection(typeof(OracleDataConnection));
        RegisteredObjects.AddConnection(typeof(MsSqlDataConnection));

        if (args.Contains("--serve")) return Serve();

        string reportPath = null, outPath = null, format = "pdf";
        for (int i = 0; i < args.Length - 1; i++)
        {
            if (args[i] == "--report") reportPath = args[i + 1];
            else if (args[i] == "--out") outPath = args[i + 1];
            else if (args[i] == "--format") format = (args[i + 1] ?? "pdf").ToLowerInvariant();
        }
        if (string.IsNullOrWhiteSpace(reportPath) || string.IsNullOrWhiteSpace(outPath))
        {
            Console.Error.WriteLine("Usage: FrxRender --report <file.frx> --out <file.pdf> [--format pdf|html]  (JSON options on stdin)");
            Console.Error.WriteLine("       FrxRender --serve   (warm mode for the CSS Node server)");
            return 2;
        }

        string stdin = Console.IsInputRedirected ? Console.In.ReadToEnd() : "";
        var log = new StringWriter();
        string error = Render(reportPath, outPath, format, stdin, log);
        string text = log.ToString();
        if (text.Length > 0) Console.Error.Write(text);
        if (error != null) { Console.Error.WriteLine(error); return 1; }
        return 0;
    }

    // ── Warm mode ────────────────────────────────────────────────────────────
    private static int Serve()
    {
        Console.OutputEncoding = new UTF8Encoding(false);
        var stdout = Console.Out;
        Reply(stdout, new Dictionary<string, object> { ["ready"] = true, ["pid"] = Environment.ProcessId });

        string line;
        while ((line = Console.In.ReadLine()) != null)
        {
            if (string.IsNullOrWhiteSpace(line)) continue;
            string id = null;
            var sw = Stopwatch.StartNew();
            try
            {
                using var doc = JsonDocument.Parse(line);
                var r = doc.RootElement;
                id = r.TryGetProperty("id", out var idEl) ? idEl.ToString() : null;
                if (r.TryGetProperty("quit", out var q) && q.ValueKind == JsonValueKind.True) break;

                string report = r.GetProperty("report").GetString();
                string outp   = r.GetProperty("out").GetString();
                string format = r.TryGetProperty("format", out var f) ? (f.GetString() ?? "pdf").ToLowerInvariant() : "pdf";
                string opts   = r.TryGetProperty("options", out var o) ? o.GetRawText() : "";

                var log = new StringWriter();
                string error = Render(report, outp, format, opts, log);
                var resp = new Dictionary<string, object> { ["id"] = id, ["ok"] = error == null, ["ms"] = sw.ElapsedMilliseconds };
                if (error != null) resp["error"] = error;
                string text = log.ToString();
                if (text.Length > 0) resp["log"] = text;
                Reply(stdout, resp);
            }
            catch (Exception ex)
            {
                Reply(stdout, new Dictionary<string, object> { ["id"] = id, ["ok"] = false, ["error"] = ex.ToString() });
            }
        }
        return 0;
    }

    private static void Reply(TextWriter w, Dictionary<string, object> obj)
    {
        w.WriteLine(Tag + JsonSerializer.Serialize(obj));
        w.Flush();
    }

    // ── Shared render core. Returns null on success, error text on failure. ───
    private static string Render(string reportPath, string outPath, string format, string optionsJson, TextWriter log)
    {
        if (!File.Exists(reportPath)) return $"Report not found: {reportPath}";
        try
        {
            JsonElement opts = default;
            bool hasOpts = false;
            JsonDocument optsDoc = null;
            if (!string.IsNullOrWhiteSpace(optionsJson))
            {
                optsDoc = JsonDocument.Parse(optionsJson);
                opts = optsDoc.RootElement;
                hasOpts = opts.ValueKind == JsonValueKind.Object;
            }

            using (optsDoc)
            using (var report = new Report())
            {
                report.Load(reportPath);

                // Remember the saved connection strings (schema mode writes the file back)
                var savedConn = new Dictionary<DataConnectionBase, string>();
                foreach (DataConnectionBase dc in report.Dictionary.Connections) savedConn[dc] = dc.ConnectionString;

                // Point the report's connections of this app's database type at this app's database.
                // Connections of another type are left as saved in the .frx.
                if (hasOpts && opts.TryGetProperty("connection", out var conn))
                {
                    string kind = "postgres", cs = null;
                    if (conn.ValueKind == JsonValueKind.String) cs = conn.GetString();
                    else if (conn.ValueKind == JsonValueKind.Object)
                    {
                        if (conn.TryGetProperty("kind", out var k) && k.ValueKind == JsonValueKind.String) kind = k.GetString().ToLowerInvariant();
                        if (conn.TryGetProperty("value", out var v) && v.ValueKind == JsonValueKind.String) cs = v.GetString();
                    }
                    if (!string.IsNullOrWhiteSpace(cs))
                        foreach (DataConnectionBase dc in report.Dictionary.Connections)
                        {
                            bool match = kind switch
                            {
                                "postgres" or "pg" => dc is PostgresDataConnection,
                                "oracle"           => dc is OracleDataConnection,
                                "mssql"            => dc is MsSqlDataConnection,
                                _                  => false,
                            };
                            if (match) dc.ConnectionString = cs;
                        }
                }

                if (hasOpts && opts.TryGetProperty("parameters", out var ps) && ps.ValueKind == JsonValueKind.Object)
                    foreach (var p in ps.EnumerateObject())
                        SetParam(report, p.Name, p.Value);

                // Data sources without columns (converted reports): ask the database for them
                var schemaErrors = new List<string>();
                foreach (DataConnectionBase dc in report.Dictionary.Connections)
                    foreach (TableDataSource t in dc.Tables)
                        if (t.Columns.Count == 0)
                        {
                            try { t.InitSchema(); log.WriteLine($"[schema] {t.Alias}: {t.Columns.Count} columns"); }
                            catch (Exception ex) { schemaErrors.Add($"{t.Alias}: {FirstLine(ex)}"); }
                        }

                if (format == "schema")
                {
                    foreach (var kv in savedConn) kv.Key.ConnectionString = kv.Value;   // never save the DB password
                    report.Save(outPath);
                    return schemaErrors.Count == 0 ? null : "Schema errors: " + string.Join(" | ", schemaErrors);
                }
                if (schemaErrors.Count > 0) return "Query failed — " + string.Join(" | ", schemaErrors);

                report.Prepare();

                if (hasOpts && opts.TryGetProperty("debug", out var dbg) && dbg.ValueKind == JsonValueKind.True)
                    WriteDebug(report, log);

                var dir = Path.GetDirectoryName(Path.GetFullPath(outPath));
                if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
                using var fs = File.Create(outPath);
                if (format == "html")
                {
                    var html = new HTMLExport
                    {
                        SinglePage    = true,   // all pages in one document
                        Navigator     = false,
                        Layers        = true,   // absolute positioning = same layout as the Designer
                        Pictures      = true,
                        EmbedPictures = true,   // base64 images → one self-contained file
                        SubFolder     = false,
                        PageBreaks    = true,   // CSS page breaks between report pages
                        Wysiwyg       = true,
                        EnableMargins = true,   // full paper size incl. margins → print with Margins: None
                        ShowPageBorders    = true,   // screen: white sheet with shadow (removed for print by CSS)
                        CenterAndWrapPages = true,   // screen: pages centred
                        EnableVectorObjects = true,  // barcodes etc. as sharp SVG
                    };
                    report.Export(html, fs);
                }
                else
                {
                    var pdf = new PDFSimpleExport();
                    report.Export(pdf, fs);
                }
            }
            return null;
        }
        catch (Exception ex)
        {
            return ex.ToString();
        }
    }

    private static void WriteDebug(Report report, TextWriter e)
    {
        e.WriteLine("[frx-debug] ── Report parameters ──");
        foreach (Parameter p in report.Parameters)
        {
            object v = null;
            try { v = report.GetParameterValue(p.Name); } catch { }
            e.WriteLine($"[frx-debug]   {p.Name} ({p.DataType?.Name ?? "?"}) = {Show(v)}");
        }
        e.WriteLine("[frx-debug] ── Data sources ──");
        foreach (DataConnectionBase c in report.Dictionary.Connections)
        {
            e.WriteLine($"[frx-debug] Connection {c.Name} ({c.GetType().Name})");
            foreach (TableDataSource t in c.Tables)
            {
                int rows = -1;
                try { rows = t.RowCount; } catch { }
                e.WriteLine($"[frx-debug]   {t.Name}: enabled={t.Enabled} rows={rows}");
                foreach (CommandParameter cp in t.Parameters)
                    e.WriteLine($"[frx-debug]     @{cp.Name} type={cp.DataType} expr=\"{cp.Expression}\" default=\"{cp.DefaultValue}\" value={Show(cp.Value)}");
                string sql = (t.SelectCommand ?? "").Replace("\r", " ").Replace("\n", " ");
                int w = sql.IndexOf("where", StringComparison.OrdinalIgnoreCase);
                if (w >= 0) e.WriteLine($"[frx-debug]     SQL …{sql.Substring(w, Math.Min(160, sql.Length - w))}");
            }
        }
    }
    private static string FirstLine(Exception ex)
    {
        var e = ex; while (e.InnerException != null) e = e.InnerException;
        return (e.Message ?? "").Split('\n')[0].Trim();
    }
    private static string Show(object v) => v == null ? "NULL" : v is string s ? $"\"{s}\"" : $"{v} ({v.GetType().Name})";

    /// <summary>
    /// Set a report parameter. If the report does not define it, it is CREATED with the
    /// value's own type, so every form field (docid, buyer, …) can be used as [docid] in
    /// query-parameter expressions and text objects without adding it in the Designer.
    /// Existing parameters keep their declared type (the value is converted to it).
    /// </summary>
    private static void SetParam(Report report, string name, JsonElement v)
    {
        object val = v.ValueKind switch
        {
            JsonValueKind.String => v.GetString(),
            JsonValueKind.Number => v.TryGetInt64(out var l) ? l : v.GetDouble(),
            JsonValueKind.True   => true,
            JsonValueKind.False  => false,
            JsonValueKind.Null   => null,
            _                    => v.GetRawText(),
        };

        Parameter existing = report.GetParameter(name);
        if (existing == null)
        {
            var p = new Parameter(name) { DataType = val?.GetType() ?? typeof(string) };
            report.Parameters.Add(p);
            report.SetParameterValue(name, val);
            return;
        }

        if (existing.DataType != null && val != null && existing.DataType != val.GetType())
        {
            try
            {
                var target = Nullable.GetUnderlyingType(existing.DataType) ?? existing.DataType;
                val = target == typeof(DateTime) && val is string ds
                    ? DateTime.Parse(ds, CultureInfo.InvariantCulture)
                    : Convert.ChangeType(val, target, CultureInfo.InvariantCulture);
            }
            catch { /* keep the raw value — FastReport reports a clear error if it is unusable */ }
        }
        report.SetParameterValue(name, val);
    }
}