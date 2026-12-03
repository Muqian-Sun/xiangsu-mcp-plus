$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class XiangsuWindows {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint from, uint to, bool attach);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  public static bool Activate(long handle, uint expectedPid) {
    var hwnd = new IntPtr(handle);
    uint pid;
    if (!IsWindow(hwnd) || GetWindowThreadProcessId(hwnd, out pid) == 0 || pid != expectedPid)
      throw new Exception("FOCUS_TARGET_GONE: original window no longer belongs to its process");
    if (SetForegroundWindow(hwnd) && GetForegroundWindow() == hwnd) return true;
    uint ignored;
    var front = GetWindowThreadProcessId(GetForegroundWindow(), out ignored);
    var current = GetCurrentThreadId();
    bool attached = front != current && AttachThreadInput(current, front, true);
    try { return SetForegroundWindow(hwnd) && GetForegroundWindow() == hwnd; }
    finally { if (attached) AttachThreadInput(current, front, false); }
  }
}
'@
while ($null -ne ($line = [Console]::ReadLine())) {
  $request = $null
  try {
    $request = $line | ConvertFrom-Json
    $value = $null
    switch ($request.operation) {
      'front' {
        $hwnd = [XiangsuWindows]::GetForegroundWindow()
        if ($hwnd -ne [IntPtr]::Zero) {
          [uint32]$processId = 0
          [void][XiangsuWindows]::GetWindowThreadProcessId($hwnd, [ref]$processId)
          $exePath = $null
          try { $exePath = (Get-Process -Id $processId).Path } catch { }
          $value = @{ pid = $processId; hwnd = $hwnd.ToInt64().ToString(); exe_path = $exePath }
        }
      }
      'activate' {
        if (-not [XiangsuWindows]::Activate([long]$request.app.hwnd, [uint32]$request.app.pid)) {
          throw 'WINDOWS_FOREGROUND_DENIED: Windows refused to restore the original foreground window'
        }
        $value = @{ activated = $true }
      }
      'start' {
        $info = [System.Diagnostics.ProcessStartInfo]::new()
        $info.FileName = $request.exe
        $info.UseShellExecute = $true
        $info.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Minimized
        $started = [System.Diagnostics.Process]::Start($info)
        $value = @{ started = $true; pid = $started.Id }
      }
      default { throw "WINDOWS_HOST_UNKNOWN_OPERATION: $($request.operation)" }
    }
    @{ id = $request.id; value = $value } | ConvertTo-Json -Depth 6 -Compress
  } catch {
    @{ id = $request.id; error = $_.Exception.Message } | ConvertTo-Json -Compress
  }
}
