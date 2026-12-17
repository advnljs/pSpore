// Windows Script Host (JScript). Only a completed scan returns the idle code.
// Other programs may add diagnostics to stdout, so do not return data there.
var target = WScript.Arguments.Item(0).toLowerCase();
var updater = Number(WScript.Arguments.Item(1));
var desktop = target + "\\pspore.exe";
var node = target + "\\resources\\node\\node.exe";
var wmi = GetObject("winmgmts:\\\\.\\root\\cimv2");
var rows = wmi.ExecQuery("SELECT ProcessId, ExecutablePath FROM Win32_Process WHERE Name='pSpore.exe' OR Name='node.exe'");
var foundSelf = false;
for (var items = new Enumerator(rows); !items.atEnd(); items.moveNext()) {
  var item = items.item();
  var path = String(item.ExecutablePath).toLowerCase();
  if (Number(item.ProcessId) === updater) {
    foundSelf = path === node;
  } else if (path === desktop || path === node) {
    WScript.Quit(10);
  }
}
WScript.Quit(foundSelf ? 22 : 23);
