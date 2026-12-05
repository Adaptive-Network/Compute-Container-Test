// Lists the plugin libraries a Grasshopper definition references.
//   gh-plugins <file.gh|file.ghx>   -> JSON [{ name, version, author, id }] on stdout
//   gh-plugins --self-test          -> round-trips a generated archive through the parser
using System.Runtime.Loader;
using System.Text.Json;
using GH_IO.Serialization;

// On Linux, GH_IO and Rhino's cross-platform System.Drawing.Common live in the Rhino folder, not next to us.
// Register before anything touches a GH_IO type.
var rhinoDir = Environment.GetEnvironmentVariable("RHINO_DIR") ?? "/usr/lib/rhino3d";
if (Directory.Exists(rhinoDir))
{
    AssemblyLoadContext.Default.Resolving += (ctx, name) =>
    {
        var path = Path.Combine(rhinoDir, name.Name + ".dll");
        return File.Exists(path) ? ctx.LoadFromAssemblyPath(path) : null;
    };
}

if (args is ["--self-test"]) return SelfTest();
if (args.Length != 1)
{
    Console.Error.WriteLine("usage: gh-plugins <file.gh|file.ghx> | --self-test");
    return 2;
}
int code;
try
{
    Console.WriteLine(JsonSerializer.Serialize(Extract(args[0]), new JsonSerializerOptions { PropertyNamingPolicy = JsonNamingPolicy.CamelCase }));
    code = 0;
}
catch (Exception e)
{
    Console.Error.WriteLine(e.Message);
    code = 1;
}
return HardExit(code);

// ponytail: reading a binary .gh loads Rhino's System.Drawing.Common, which starts Rhino's native host;
// that host crashes during .NET shutdown on Linux (exit 134). Output is complete by then, so flush and
// leave through libc _exit, skipping the shutdown. Drop this if a later Rhino build exits cleanly.
static int HardExit(int code)
{
    Console.Out.Flush();
    Console.Error.Flush();
    if (OperatingSystem.IsLinux()) LibC.Exit(code);
    return code;
}

static List<Plugin> Extract(string path)
{
    var archive = new GH_Archive();
    if (!archive.ReadFromFile(path)) throw new InvalidOperationException($"could not read {path}");
    return FromRoot(archive.GetRootNode);
}

// Layout: Definition > GHALibraries > Library { Name, Version, Author, Id }. Checked against real Rhino 8 files.
// Skipped: entries with no name and an empty Id, and Grasshopper's own core library (empty Id). Duplicates are removed.
static List<Plugin> FromRoot(GH_Chunk root)
{
    var plugins = new List<Plugin>();
    if (root.FindChunk("Definition") is not GH_Chunk definition) return plugins;
    if (definition.FindChunk("GHALibraries") is not GH_Chunk libraries) return plugins;
    foreach (var item in libraries.Chunks)
    {
        if (item is not GH_Chunk lib || lib.Name != "Library") continue;
        var plugin = new Plugin(Str(lib, "Name"), Str(lib, "Version"), Str(lib, "Author"), Id(lib));
        var emptyId = plugin.Id is null or "00000000-0000-0000-0000-000000000000";
        if (emptyId && (string.IsNullOrEmpty(plugin.Name) || plugin.Name == "Grasshopper")) continue;
        plugins.Add(plugin);
    }
    return plugins.Distinct().ToList();
}

static string? Str(GH_Chunk c, string name) => c.ItemExists(name) ? c.GetString(name) : null;
static string? Id(GH_Chunk c)
{
    var g = Guid.Empty;
    return c.ItemExists("Id") && c.TryGetGuid("Id", ref g) ? g.ToString() : null;
}

static int SelfTest()
{
    var id = Guid.NewGuid();
    var archive = new GH_Archive();
    var root = archive.CreateTopLevelNode("Definition");
    var libraries = root.CreateChunk("GHALibraries");
    var lib = libraries.CreateChunk("Library", 0);
    lib.SetString("Name", "TestPlugin");
    lib.SetString("Version", "1.2.3.0");
    lib.SetString("Author", "Test Author");
    lib.SetGuid("Id", id);
    // Round-trip through XML in memory (WriteToFile pops UI on Windows builds of GH_IO).
    var reread = new GH_Archive();
    if (!reread.Deserialize_Xml(archive.Serialize_Xml())) throw new InvalidOperationException("could not re-read test archive");
    var got = FromRoot(reread.GetRootNode);
    var ok = got.Count == 1 && got[0] == new Plugin("TestPlugin", "1.2.3.0", "Test Author", id.ToString());
    Console.WriteLine(ok ? "self-test passed" : $"self-test FAILED: {JsonSerializer.Serialize(got)}");
    return ok ? 0 : 1;
}

record Plugin(string? Name, string? Version, string? Author, string? Id);

static class LibC
{
    [System.Runtime.InteropServices.DllImport("libc", EntryPoint = "_exit")]
    public static extern void Exit(int status);
}
