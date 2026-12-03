using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

// Read-only window discovery. Never reads game memory or sends game input.
class GameWindow {
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int left, top, right, bottom; }
  [StructLayout(LayoutKind.Sequential)] struct POINT { public int x, y; }
  delegate bool EnumProc(IntPtr hwnd, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc proc, IntPtr data);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr hwnd, out RECT rect);
  [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr hwnd, ref POINT point);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder name, ref uint size);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  static string target;
  static uint owner;
  static volatile bool running = true;
  static readonly object gate = new object();
  static string Image(uint pid) {
    IntPtr p = OpenProcess(0x1000, false, pid);
    if (p == IntPtr.Zero) return "";
    try { uint size = 32768; var b = new StringBuilder((int)size); return QueryFullProcessImageName(p, 0, b, ref size) ? b.ToString() : ""; }
    finally { CloseHandle(p); }
  }
  static bool Match(IntPtr hwnd, out uint pid) {
    GetWindowThreadProcessId(hwnd, out pid);
    if (target.Length == 0) return false;
    return String.Equals(Image(pid), target, StringComparison.OrdinalIgnoreCase);
  }
  static bool GameClient(IntPtr hwnd, out RECT rect, out uint pid) {
    rect = new RECT();
    pid = 0;
    return IsWindowVisible(hwnd) && !IsIconic(hwnd) && GetClientRect(hwnd, out rect)
      && rect.right > 300 && rect.bottom > 200 && Match(hwnd, out pid);
  }
  static void Emit(object value) {
    lock (gate) { Console.WriteLine(new JavaScriptSerializer().Serialize(value)); Console.Out.Flush(); }
  }
  static void Main(string[] args) {
    if (args.Length != 2 || !UInt32.TryParse(args[1], out owner)) return;
    target = args[0].Length == 0 ? "" : Path.GetFullPath(args[0]);
    SetProcessDPIAware();
    new Thread(() => {
      string line;
      try { while ((line = Console.ReadLine()) != null) {
        // A deliberate close may restore ONLY this verified game, and ONLY
        // while a window of this assistant still owns the foreground.
        if (line.Length > 128 || !line.StartsWith("focus:")) continue;
        long h; if (!Int64.TryParse(line.Substring(6), out h)) continue;
        IntPtr focusForeground = GetForegroundWindow();
        uint foregroundPid = 0, pid;
        bool ownForeground = focusForeground != IntPtr.Zero
          && GetWindowThreadProcessId(focusForeground, out foregroundPid) != 0
          && foregroundPid == owner;
        var hwnd = new IntPtr(h);
        bool ok = ownForeground && Match(hwnd, out pid) && IsWindowVisible(hwnd) && !IsIconic(hwnd) && SetForegroundWindow(hwnd);
        Emit(new { type = "focus", ok = ok });
      }} catch (IOException) {} finally { running = false; }
    }) { IsBackground = true }.Start();
    IntPtr cachedHwnd = IntPtr.Zero;
    uint cachedPid = 0;
    while (running) {
      IntPtr foreground = GetForegroundWindow(), found = IntPtr.Zero;
      uint foregroundPid = 0;
      bool ownForeground = foreground != IntPtr.Zero
        && GetWindowThreadProcessId(foreground, out foregroundPid) != 0
        && foregroundPid == owner;
      RECT bounds = new RECT();
      RECT rect; uint pid;
      if (foreground != IntPtr.Zero && GameClient(foreground, out rect, out pid)) {
        found = foreground;
        cachedPid = pid;
        bounds = rect;
      } else if (cachedHwnd != IntPtr.Zero && GameClient(cachedHwnd, out rect, out pid) && pid == cachedPid) {
        found = cachedHwnd;
        bounds = rect;
      } else {
        cachedPid = 0;
        if (target.Length != 0) EnumWindows((hwnd, unused) => {
          RECT candidate; uint candidatePid;
          if (!GameClient(hwnd, out candidate, out candidatePid)) return true;
          found = hwnd;
          cachedPid = candidatePid;
          bounds = candidate;
          return false;
        }, IntPtr.Zero);
      }
      cachedHwnd = found;
      POINT origin = new POINT();
      bool available = found != IntPtr.Zero && ClientToScreen(found, ref origin);
      Emit(new { type = "window", hwnd = found.ToInt64().ToString(), available = available,
        gameForeground = available && foreground == found, ownForeground = ownForeground,
        x = origin.x, y = origin.y, width = bounds.right - bounds.left, height = bounds.bottom - bounds.top });
      Thread.Sleep(250);
    }
  }
}
