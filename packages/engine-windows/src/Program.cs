// a11y-fixup Windows sidecar: newline-delimited JSON-RPC 2.0 over stdio.
// See ../PROTOCOL.md. stdout carries only protocol messages; diagnostics go to stderr.
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using A11yFixup.Win;

if (args.Contains("--version"))
{
    Console.WriteLine(Versions.Sidecar);
    return 0;
}

if (args.Contains("--self-test"))
{
    // Used by CI after signing: proves the single-file exe starts and can load its engines.
    Console.WriteLine(JsonSerializer.Serialize(Versions.Describe(), Json.Options));
    return 0;
}

var protocolOut = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true, NewLine = "\n" };
// Anything a library writes to Console.Out must not corrupt the protocol stream.
Console.SetOut(Console.Error);

var server = new RpcServer(protocolOut);
using var stdin = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
string? line;
while ((line = await stdin.ReadLineAsync()) is not null)
{
    if (string.IsNullOrWhiteSpace(line)) continue;
    if (!server.Handle(line)) break;
}
server.Dispose();
return 0;

namespace A11yFixup.Win
{
    internal static class Json
    {
        public static readonly JsonSerializerOptions Options = new()
        {
            PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
            DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull,
            PropertyNameCaseInsensitive = true,
        };
    }

    internal sealed class RpcServer : IDisposable
    {
        private readonly StreamWriter _out;
        private readonly Session _session = new();

        public RpcServer(StreamWriter output) => _out = output;

        /// <summary>Handles one request line. Returns false when the client asked to shut down.</summary>
        public bool Handle(string line)
        {
            JsonNode? id = null;
            try
            {
                var req = JsonNode.Parse(line)?.AsObject() ?? throw new RpcException(-32700, "Parse error");
                id = req["id"]?.DeepClone();
                var method = req["method"]?.GetValue<string>() ?? throw new RpcException(-32600, "Missing method");
                var p = req["params"] as JsonObject ?? new JsonObject();
                if (method == "shutdown")
                {
                    Respond(id, JsonValue.Create(true));
                    return false;
                }
                var result = method switch
                {
                    "ping" => JsonSerializer.SerializeToNode(Versions.Describe(), Json.Options),
                    "launch" => _session.Launch(p.Deserialize<LaunchParams>(Json.Options)!),
                    "kill" => _session.Kill(p.Deserialize<KillParams>(Json.Options)!),
                    "listWindows" => _session.ListWindows(p.Deserialize<KillParams>(Json.Options)!),
                    "scan" => _session.Scan(p.Deserialize<ScanParams>(Json.Options)!),
                    _ => throw new RpcException(-32601, $"Unknown method {method}"),
                };
                Respond(id, result);
            }
            catch (RpcException ex)
            {
                RespondError(id, ex.Code, ex.Message);
            }
            catch (UnauthorizedAccessException ex)
            {
                RespondError(id, -32001, "Access denied by UI Automation. The target app may run elevated: run the scan at the same privilege level. " + ex.Message);
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine(ex);
                RespondError(id, -32000, ex.GetBaseException().Message);
            }
            return true;
        }

        private void Respond(JsonNode? id, JsonNode? result)
        {
            var msg = new JsonObject { ["jsonrpc"] = "2.0", ["id"] = id, ["result"] = result };
            _out.WriteLine(msg.ToJsonString());
        }

        private void RespondError(JsonNode? id, int code, string message)
        {
            var msg = new JsonObject { ["jsonrpc"] = "2.0", ["id"] = id, ["error"] = new JsonObject { ["code"] = code, ["message"] = message } };
            _out.WriteLine(msg.ToJsonString());
        }

        public void Dispose() => _session.Dispose();
    }

    internal sealed class RpcException(int code, string message) : Exception(message)
    {
        public int Code { get; } = code;
    }
}
