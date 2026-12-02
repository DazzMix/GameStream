// Windows input bridge for GameStream remote control.
// Reads a tiny line protocol from stdin; no network access is implemented here.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <string.h>
#include <set>

using VigemClient = void*;
using VigemTarget = void*;
using VigemError = uint32_t;
struct XusbReport {
  USHORT buttons;
  BYTE leftTrigger;
  BYTE rightTrigger;
  SHORT leftX;
  SHORT leftY;
  SHORT rightX;
  SHORT rightY;
};

static HMODULE vigemDll = nullptr;
static VigemClient vigemClient = nullptr;
static VigemTarget vigemTarget = nullptr;
static bool gamepadReady = false;
static bool gamepadAttempted = false;
static bool vigemConnected = false;
static bool vigemTargetAdded = false;
static bool gamepadAvailable = false;
static const char* gamepadUnavailableReason = "missing-client";
static std::set<unsigned> pressedKeys;
static std::set<unsigned> pressedMouse;

using FnAlloc = VigemClient (__cdecl*)();
using FnFree = void (__cdecl*)(VigemClient);
using FnConnect = VigemError (__cdecl*)(VigemClient);
using FnDisconnect = void (__cdecl*)(VigemClient);
using FnTargetAlloc = VigemTarget (__cdecl*)();
using FnTargetFree = void (__cdecl*)(VigemTarget);
using FnTargetAdd = VigemError (__cdecl*)(VigemClient, VigemTarget);
using FnTargetRemove = VigemError (__cdecl*)(VigemClient, VigemTarget);
using FnX360Update = VigemError (__cdecl*)(VigemClient, VigemTarget, XusbReport);

static FnAlloc pAlloc = nullptr;
static FnConnect pConnect = nullptr;
static FnTargetAlloc pTargetAlloc = nullptr;
static FnTargetAdd pTargetAdd = nullptr;
static FnFree pFree = nullptr;
static FnDisconnect pDisconnect = nullptr;
static FnTargetFree pTargetFree = nullptr;
static FnTargetRemove pTargetRemove = nullptr;
static FnX360Update pX360Update = nullptr;

static void status(const char* text) {
  puts(text);
  fflush(stdout);
}

static bool loadVigemClient() {
  if (vigemDll) return pAlloc && pConnect && pFree && pDisconnect && pTargetAlloc && pTargetFree && pTargetAdd && pTargetRemove && pX360Update;
  vigemDll = LoadLibraryW(L"ViGEmClient.dll");
  if (!vigemDll) { gamepadUnavailableReason = "missing-client"; return false; }
  auto get = [](const char* name) { return GetProcAddress(vigemDll, name); };
  pAlloc = reinterpret_cast<FnAlloc>(get("vigem_alloc"));
  pFree = reinterpret_cast<FnFree>(get("vigem_free"));
  pConnect = reinterpret_cast<FnConnect>(get("vigem_connect"));
  pDisconnect = reinterpret_cast<FnDisconnect>(get("vigem_disconnect"));
  pTargetAlloc = reinterpret_cast<FnTargetAlloc>(get("vigem_target_x360_alloc"));
  pTargetFree = reinterpret_cast<FnTargetFree>(get("vigem_target_free"));
  pTargetAdd = reinterpret_cast<FnTargetAdd>(get("vigem_target_add"));
  pTargetRemove = reinterpret_cast<FnTargetRemove>(get("vigem_target_remove"));
  pX360Update = reinterpret_cast<FnX360Update>(get("vigem_target_x360_update"));
  if (!pAlloc || !pFree || !pConnect || !pDisconnect || !pTargetAlloc || !pTargetFree || !pTargetAdd || !pTargetRemove || !pX360Update) {
    gamepadUnavailableReason = "invalid-client";
    return false;
  }
  return true;
}

// Probe the optional driver without creating a visible virtual controller.
static bool probeGamepad() {
  if (!loadVigemClient()) return false;
  VigemClient probe = pAlloc();
  if (!probe) { gamepadUnavailableReason = "client-allocation-failed"; return false; }
  const VigemError result = pConnect(probe);
  if (result == 0) pDisconnect(probe);
  pFree(probe);
  if (result != 0) { gamepadUnavailableReason = "bus-not-installed"; return false; }
  gamepadAvailable = true;
  return true;
}

static bool initGamepad() {
  if (gamepadAttempted) return gamepadReady;
  gamepadAttempted = true;
  if (!gamepadAvailable && !probeGamepad()) {
    char message[96];
    snprintf(message, sizeof(message), "GAMEPAD_UNAVAILABLE %s", gamepadUnavailableReason);
    status(message);
    return false;
  }
  vigemClient = pAlloc();
  if (!vigemClient || pConnect(vigemClient) != 0) {
    if (vigemClient && pFree) pFree(vigemClient);
    vigemClient = nullptr;
    gamepadUnavailableReason = "bus-not-installed";
    status("GAMEPAD_UNAVAILABLE bus-not-installed");
    return false;
  }
  vigemConnected = true;
  vigemTarget = pTargetAlloc();
  if (!vigemTarget || pTargetAdd(vigemClient, vigemTarget) != 0) {
    gamepadUnavailableReason = "target-failed";
    status("GAMEPAD_UNAVAILABLE target-failed");
    return false;
  }
  vigemTargetAdded = true;
  gamepadReady = true;
  status("GAMEPAD_READY");
  return true;
}

static void sendKey(unsigned vk, bool down) {
  if (!vk || vk > 0xff || vk == VK_LWIN || vk == VK_RWIN || vk == VK_APPS) return;
  INPUT in{};
  in.type = INPUT_KEYBOARD;
  // Игры часто читают скан-коды (Raw Input / DirectInput), поэтому шлём клавишу как скан-код,
  // с флагом «расширенной» для стрелок, Insert/Delete/Home/End/PageUp/PageDown, правых Ctrl/Alt.
  const UINT sc = MapVirtualKeyW(vk, MAPVK_VK_TO_VSC_EX);
  if (sc != 0) {
    in.ki.wScan = static_cast<WORD>(sc & 0xff);
    in.ki.dwFlags = KEYEVENTF_SCANCODE | ((sc & 0xff00) ? KEYEVENTF_EXTENDEDKEY : 0);
  } else {
    in.ki.wVk = static_cast<WORD>(vk);
  }
  if (!down) in.ki.dwFlags |= KEYEVENTF_KEYUP;
  if (SendInput(1, &in, sizeof(INPUT)) == 1) {
    if (down) pressedKeys.insert(vk); else pressedKeys.erase(vk);
  }
}

static DWORD mouseFlag(unsigned button, bool down) {
  static const DWORD flags[5][2] = {
    { MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP },
    { MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP },
    { MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP },
    { MOUSEEVENTF_XDOWN, MOUSEEVENTF_XUP },
    { MOUSEEVENTF_XDOWN, MOUSEEVENTF_XUP },
  };
  return button < 5 ? flags[button][down ? 0 : 1] : 0;
}

static void sendMouseButton(unsigned button, bool down) {
  if (button > 4) return;
  INPUT in{};
  in.type = INPUT_MOUSE;
  in.mi.dwFlags = mouseFlag(button, down);
  if (button >= 3) in.mi.mouseData = button == 3 ? XBUTTON1 : XBUTTON2;
  if (SendInput(1, &in, sizeof(INPUT)) == 1) {
    if (down) pressedMouse.insert(button); else pressedMouse.erase(button);
  }
}

static void sendMove(int dx, int dy) {
  INPUT in{};
  in.type = INPUT_MOUSE;
  in.mi.dx = dx;
  in.mi.dy = dy;
  in.mi.dwFlags = MOUSEEVENTF_MOVE;
  SendInput(1, &in, sizeof(INPUT));
}

// Абсолютный курсор: цель — прямоугольник экрана (S) или окно (W)
static bool targetIsWindow = false;
static HWND targetWindow = nullptr;
static RECT targetRect = {0, 0, 0, 0};
static bool targetSet = false;

static bool currentTargetRect(RECT* out) {
  if (!targetSet) return false;
  if (targetIsWindow) {
    if (!targetWindow || !IsWindow(targetWindow) || !GetWindowRect(targetWindow, out)) return false;
    return out->right > out->left && out->bottom > out->top;
  }
  *out = targetRect;
  return out->right > out->left && out->bottom > out->top;
}

static void sendAbsolute(double nx, double ny) {
  RECT r;
  if (!currentTargetRect(&r)) return;
  if (nx < 0) nx = 0; if (nx > 1) nx = 1;
  if (ny < 0) ny = 0; if (ny > 1) ny = 1;
  const double px = r.left + nx * (r.right - r.left - 1);
  const double py = r.top + ny * (r.bottom - r.top - 1);
  const int vx = GetSystemMetrics(SM_XVIRTUALSCREEN), vy = GetSystemMetrics(SM_YVIRTUALSCREEN);
  const int vw = GetSystemMetrics(SM_CXVIRTUALSCREEN), vh = GetSystemMetrics(SM_CYVIRTUALSCREEN);
  if (vw < 2 || vh < 2) return;
  INPUT in{};
  in.type = INPUT_MOUSE;
  in.mi.dx = static_cast<LONG>((px - vx) * 65535.0 / (vw - 1));
  in.mi.dy = static_cast<LONG>((py - vy) * 65535.0 / (vh - 1));
  in.mi.dwFlags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
  SendInput(1, &in, sizeof(INPUT));
}

static void sendWheel(int delta) {
  INPUT in{};
  in.type = INPUT_MOUSE;
  in.mi.mouseData = static_cast<DWORD>(delta);
  in.mi.dwFlags = MOUSEEVENTF_WHEEL;
  SendInput(1, &in, sizeof(INPUT));
}

static SHORT axisValue(double value, bool invert = false) {
  if (invert) value = -value;
  if (value < -1.0) value = -1.0;
  if (value > 1.0) value = 1.0;
  const double scaled = value < 0 ? value * 32768.0 : value * 32767.0;
  return static_cast<SHORT>(scaled);
}

static void sendGamepad(unsigned buttons, unsigned lt, unsigned rt, double lx, double ly, double rx, double ry) {
  if (!initGamepad()) return;
  // Standard Gamepad API -> XInput button bit layout.
  static const USHORT map[17] = {
    0x1000, 0x2000, 0x4000, 0x8000, 0x0100, 0x0200, 0, 0,
    0x0020, 0x0010, 0x0040, 0x0080, 0x0001, 0x0002, 0x0004, 0x0008, 0x0400
  };
  XusbReport report{};
  for (unsigned i = 0; i < 17; ++i) if (buttons & (1u << i)) report.buttons |= map[i];
  report.leftTrigger = static_cast<BYTE>(lt > 255 ? 255 : lt);
  report.rightTrigger = static_cast<BYTE>(rt > 255 ? 255 : rt);
  report.leftX = axisValue(lx);
  report.leftY = axisValue(ly, true);
  report.rightX = axisValue(rx);
  report.rightY = axisValue(ry, true);
  if (pX360Update(vigemClient, vigemTarget, report) != 0) {
    gamepadReady = false;
    status("GAMEPAD_UNAVAILABLE update-failed");
  }
}

static void releaseAll() {
  const auto keys = pressedKeys;
  const auto buttons = pressedMouse;
  pressedKeys.clear();
  pressedMouse.clear();
  for (unsigned vk : keys) sendKey(vk, false);
  for (unsigned button : buttons) sendMouseButton(button, false);
  if (gamepadReady) sendGamepad(0, 0, 0, 0, 0, 0, 0);
}

static void cleanup() {
  releaseAll();
  if (vigemConnected && vigemTargetAdded && vigemClient && vigemTarget && pTargetRemove) pTargetRemove(vigemClient, vigemTarget);
  if (vigemTarget && pTargetFree) pTargetFree(vigemTarget);
  if (vigemConnected && vigemClient && pDisconnect) pDisconnect(vigemClient);
  if (vigemClient && pFree) pFree(vigemClient);
  if (vigemDll) FreeLibrary(vigemDll);
}

int main() {
  SetProcessDPIAware();
  status("READY");
  if (probeGamepad()) status("GAMEPAD_AVAILABLE");
  else {
    char message[96];
    snprintf(message, sizeof(message), "GAMEPAD_UNAVAILABLE %s", gamepadUnavailableReason);
    status(message);
  }
  char line[512];
  while (fgets(line, sizeof(line), stdin)) {
    char type = 0;
    int a = 0, b = 0, c = 0, d = 0;
    double x = 0, y = 0, z = 0, w = 0;
    unsigned mask = 0;
    if (line[0] == 'R') { releaseAll(); continue; }
    if (line[0] == 'T') {
      char kind = 0; long left = 0, top = 0, width = 0, height = 0; unsigned long long hwnd = 0;
      if (sscanf(line, "T %c %ld %ld %ld %ld", &kind, &left, &top, &width, &height) == 5 && kind == 'S' && width > 0 && height > 0 && width < 100000 && height < 100000) {
        targetIsWindow = false; targetRect = { left, top, left + width, top + height }; targetSet = true;
      } else if (sscanf(line, "T %c %llu", &kind, &hwnd) == 2 && kind == 'W' && hwnd != 0) {
        targetIsWindow = true; targetWindow = reinterpret_cast<HWND>(static_cast<uintptr_t>(hwnd)); targetSet = true;
      }
      continue;
    }
    if (line[0] == 'A') {
      if (sscanf(line, "A %lf %lf", &x, &y) == 2) sendAbsolute(x, y);
      continue;
    }
    if (sscanf(line, "%c %d %d", &type, &a, &b) == 3 && type == 'K') {
      sendKey(static_cast<unsigned>(a), b != 0); continue;
    }
    if (sscanf(line, "%c %d %d", &type, &a, &b) == 3 && type == 'M') {
      if (a < -1000) a = -1000; if (a > 1000) a = 1000;
      if (b < -1000) b = -1000; if (b > 1000) b = 1000;
      sendMove(a, b); continue;
    }
    if (sscanf(line, "%c %d %d", &type, &a, &b) == 3 && type == 'B') {
      sendMouseButton(static_cast<unsigned>(a), b != 0); continue;
    }
    if (sscanf(line, "%c %d", &type, &a) == 2 && type == 'W') {
      if (a < -1200) a = -1200; if (a > 1200) a = 1200;
      sendWheel(a); continue;
    }
    if (sscanf(line, "%c %u %d %d %lf %lf %lf %lf", &type, &mask, &a, &b, &x, &y, &z, &w) == 8 && type == 'G') {
      sendGamepad(mask, static_cast<unsigned>(a), static_cast<unsigned>(b), x, y, z, w); continue;
    }
  }
  cleanup();
  return 0;
}
