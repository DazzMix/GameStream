// Захват звука Windows по процессам. Пишет в stdout PCM 16 бит, 48 кГц, стерео.
//   audiocap window <HWND>      только звук программы, которой принадлежит окно
//   audiocap screen <ownPID>    все программы, кроме Discord и самого приложения
#define _WIN32_WINNT 0x0A00
#include <windows.h>
#include <initguid.h>
#include <mmdeviceapi.h>
#include <audioclient.h>
#include <tlhelp32.h>
#include <io.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include <wchar.h>
#include <audiopolicy.h>
#include <deque>
#include <memory>
#include "targets.h"

DEFINE_GUID(CLSID_Enumerator, 0xBCDE0395, 0xE52F, 0x467C, 0x8E, 0x3D, 0xC4, 0x57, 0x92, 0x91, 0x69, 0x2E);
DEFINE_GUID(IID_Enumerator, 0xA95664D2, 0x9614, 0x4F35, 0xA7, 0x46, 0xDE, 0x8D, 0xB6, 0x36, 0x17, 0xE6);
DEFINE_GUID(IID_Manager2, 0x77AA99A0, 0x1BD6, 0x484F, 0x8B, 0xC7, 0x2C, 0x65, 0x4C, 0x9A, 0x9B, 0x6F);
DEFINE_GUID(IID_Control2, 0xbfb7ff88, 0x7239, 0x4fc9, 0x8f, 0xa2, 0x07, 0xc9, 0x50, 0xbe, 0x9c, 0x6d);
DEFINE_GUID(IID_Client, 0x1CB9AD4C, 0xDBFA, 0x4c32, 0xB1, 0x78, 0xC2, 0xF5, 0x68, 0xA7, 0x03, 0xB2);
DEFINE_GUID(IID_Capture, 0xC8ADBD64, 0xE71E, 0x48a0, 0xA4, 0xDE, 0x18, 0x5C, 0x39, 0x5C, 0xD3, 0x17);
DEFINE_GUID(IID_Handler, 0x41D949AB, 0x9862, 0x444A, 0x80, 0xF6, 0xC2, 0x61, 0x33, 0x4D, 0xA5, 0xEB);
DEFINE_GUID(IID_Agile, 0x94ea2b94, 0xe9cc, 0x49e0, 0xc0, 0xff, 0xee, 0x64, 0xca, 0x8f, 0x5b, 0x90);

// этих объявлений нет в заголовках MinGW
struct LoopbackParams { DWORD pid; int mode; };           // mode: 0 включить дерево, 1 исключить
struct ActivationParams { int type; LoopbackParams loop; }; // type: 1 = process loopback
typedef HRESULT (WINAPI *ActivateFn)(LPCWSTR, REFIID, PROPVARIANT*,
  IActivateAudioInterfaceCompletionHandler*, IActivateAudioInterfaceAsyncOperation**);

struct Handler : IActivateAudioInterfaceCompletionHandler {
  HANDLE done = CreateEventW(nullptr, TRUE, FALSE, nullptr);
  HRESULT STDMETHODCALLTYPE QueryInterface(REFIID id, void** out) override {
    if (IsEqualIID(id, IID_IUnknown) || IsEqualIID(id, IID_Handler) || IsEqualIID(id, IID_Agile)) {
      *out = this; return S_OK;
    }
    *out = nullptr; return E_NOINTERFACE;
  }
  ULONG STDMETHODCALLTYPE AddRef() override { return 1; }
  ULONG STDMETHODCALLTYPE Release() override { return 1; }
  HRESULT STDMETHODCALLTYPE ActivateCompleted(IActivateAudioInterfaceAsyncOperation*) override {
    SetEvent(done); return S_OK;
  }
};

// окна приложений из Microsoft Store принадлежат ApplicationFrameHost, ищем настоящий процесс
struct Child { DWORD host, found; };
static BOOL CALLBACK findChild(HWND h, LPARAM p) {
  Child* c = (Child*)p; DWORD pid = 0;
  GetWindowThreadProcessId(h, &pid);
  if (pid && pid != c->host) { c->found = pid; return FALSE; }
  return TRUE;
}

static int fail(const char* what, HRESULT hr) {
  fprintf(stderr, "%s: 0x%08lx\n", what, (unsigned long)hr);
  return 1;
}

// родитель закрыл stdin — завершаемся, даже если звука нет и писать нечего
static DWORD WINAPI watchParent(LPVOID) {
  char b[16]; DWORD n;
  while (ReadFile(GetStdHandle(STD_INPUT_HANDLE), b, sizeof(b), &n, nullptr) && n) {}
  ExitProcess(0);
}

// один захват: дерево процессов pid
struct Source {
  IAudioClient* client = nullptr;
  IAudioCaptureClient* capture = nullptr;
  std::deque<int16_t> fifo;
  bool primed = false;  // сначала копим запас, чтобы не было щелчков
  ~Source() {
    if (client) client->Stop();
    if (capture) capture->Release();
    if (client) client->Release();
  }
};

static HRESULT openSource(ActivateFn activate, DWORD pid, Source& source) {
  ActivationParams params = { 1, { pid, 0 } };
  PROPVARIANT pv; memset(&pv, 0, sizeof(pv));
  pv.vt = VT_BLOB;
  pv.blob.cbSize = sizeof(params);
  pv.blob.pBlobData = (BYTE*)&params;

  // обработчик не освобождаем: после таймаута система ещё может его вызвать
  Handler* handler = new Handler();
  IActivateAudioInterfaceAsyncOperation* op = nullptr;
  HRESULT hr = activate(L"VAD\\Process_Loopback", IID_Client, &pv, handler, &op);
  if (FAILED(hr)) return hr;
  if (WaitForSingleObject(handler->done, 3000) != WAIT_OBJECT_0) return E_FAIL;
  HRESULT result = E_FAIL; IUnknown* unknown = nullptr;
  hr = op->GetActivateResult(&result, &unknown);
  op->Release();
  CloseHandle(handler->done);
  if (FAILED(hr)) return hr;
  if (FAILED(result)) return result;
  hr = unknown->QueryInterface(IID_Client, (void**)&source.client);
  unknown->Release();
  if (FAILED(hr)) return hr;

  WAVEFORMATEX f; memset(&f, 0, sizeof(f));
  f.wFormatTag = WAVE_FORMAT_PCM; f.nChannels = 2; f.nSamplesPerSec = 48000; f.wBitsPerSample = 16;
  f.nBlockAlign = 4; f.nAvgBytesPerSec = 48000 * 4;
  // LOOPBACK | EVENTCALLBACK | AUTOCONVERTPCM | SRC_DEFAULT_QUALITY
  hr = source.client->Initialize(AUDCLNT_SHAREMODE_SHARED, 0x00020000 | 0x00040000 | 0x80000000 | 0x08000000,
    2000000, 0, &f, nullptr);
  if (FAILED(hr)) return hr;
  static HANDLE ready = CreateEventW(nullptr, FALSE, FALSE, nullptr);
  hr = source.client->SetEventHandle(ready);
  if (FAILED(hr)) return hr;
  hr = source.client->GetService(IID_Capture, (void**)&source.capture);
  if (FAILED(hr)) return hr;
  return source.client->Start();
}

static HRESULT drain(Source& source) {
  for (;;) {
    UINT32 frames = 0;
    HRESULT hr = source.capture->GetNextPacketSize(&frames);
    if (FAILED(hr) || !frames) return hr;
    BYTE* data; DWORD flags;
    hr = source.capture->GetBuffer(&data, &frames, &flags, nullptr, nullptr);
    if (FAILED(hr)) return hr;
    const int16_t* pcm = (const int16_t*)data;
    for (UINT32 i = 0; i < frames * 2; i++)
      source.fifo.push_back((flags & AUDCLNT_BUFFERFLAGS_SILENT) ? 0 : pcm[i]);
    source.capture->ReleaseBuffer(frames);
    // задержка не должна накапливаться: не больше 150 мс на источник
    while (source.fifo.size() > 14400) { source.fifo.pop_front(); source.fifo.pop_front(); }
  }
}

static ProcMap processes() {
  ProcMap result;
  HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
  if (snap == INVALID_HANDLE_VALUE) return result;
  PROCESSENTRY32W e; e.dwSize = sizeof(e);
  for (BOOL ok = Process32FirstW(snap, &e); ok; ok = Process32NextW(snap, &e))
    result[e.th32ProcessID] = { e.th32ParentProcessID, e.szExeFile };
  CloseHandle(snap);
  // номер завершённого родителя система может отдать новому процессу:
  // настоящий родитель всегда запущен раньше потомка
  std::map<unsigned long, ULONGLONG> born;
  for (auto& entry : result) {
    HANDLE h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, entry.first);
    if (!h) continue;
    FILETIME created, exited, kernel, user;
    if (GetProcessTimes(h, &created, &exited, &kernel, &user))
      born[entry.first] = ((ULONGLONG)created.dwHighDateTime << 32) | created.dwLowDateTime;
    CloseHandle(h);
  }
  for (auto& entry : result) {
    auto child = born.find(entry.first), parent = born.find(entry.second.parent);
    if (child != born.end() && parent != born.end() && parent->second > child->second) entry.second.parent = 0;
  }
  return result;
}

// процессы, у которых есть звуковые сессии на любом устройстве вывода
static std::set<unsigned long> audibleProcesses() {
  std::set<unsigned long> result;
  IMMDeviceEnumerator* devices = nullptr;
  if (FAILED(CoCreateInstance(CLSID_Enumerator, nullptr, CLSCTX_ALL, IID_Enumerator, (void**)&devices))) return result;
  IMMDeviceCollection* list = nullptr;
  UINT count = 0;
  if (SUCCEEDED(devices->EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE, &list))) list->GetCount(&count);
  for (UINT i = 0; i < count; i++) {
    IMMDevice* device = nullptr;
    if (FAILED(list->Item(i, &device))) continue;
    IAudioSessionManager2* manager = nullptr;
    IAudioSessionEnumerator* sessions = nullptr;
    int n = 0;
    if (SUCCEEDED(device->Activate(IID_Manager2, CLSCTX_ALL, nullptr, (void**)&manager))
        && SUCCEEDED(manager->GetSessionEnumerator(&sessions))) sessions->GetCount(&n);
    for (int j = 0; j < n; j++) {
      IAudioSessionControl* control = nullptr;
      if (FAILED(sessions->GetSession(j, &control))) continue;
      IAudioSessionControl2* control2 = nullptr;
      if (SUCCEEDED(control->QueryInterface(IID_Control2, (void**)&control2))) {
        DWORD pid = 0;
        if (SUCCEEDED(control2->GetProcessId(&pid)) && pid) result.insert(pid);
        control2->Release();
      }
      control->Release();
    }
    if (sessions) sessions->Release();
    if (manager) manager->Release();
    device->Release();
  }
  if (list) list->Release();
  devices->Release();
  return result;
}

int main(int argc, char** argv) {
  if (argc < 3) return 2;
  bool byWindow = !strcmp(argv[1], "window");
  DWORD windowPid = 0, ownPid = 0;
  HRESULT hr = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
  if (FAILED(hr)) return fail("CoInitialize", hr);
  if (byWindow) {
    HWND window = (HWND)(uintptr_t)_strtoui64(argv[2], nullptr, 10);
    GetWindowThreadProcessId(window, &windowPid);
    wchar_t cls[64] = {0};
    GetClassNameW(window, cls, 64);
    if (windowPid && !wcscmp(cls, L"ApplicationFrameWindow")) {
      Child child = { windowPid, 0 };
      EnumChildWindows(window, findChild, (LPARAM)&child);
      windowPid = child.found;
    }
    if (!windowPid) return fail("window process not found", E_FAIL);
    // дерево этого окна не должно содержать Discord или само приложение
    ProcMap procs = processes();
    ownPid = argc > 3 ? strtoul(argv[3], nullptr, 10) : 0;
    auto found = procs.find(windowPid);
    if (found != procs.end() && lower(found->second.name) == L"explorer.exe")
      return fail("explorer window has no separate sound", E_FAIL);
    std::set<unsigned long> only = pickTargets(procs, { windowPid }, ownPid);
    if (only.empty()) return fail("window contains Discord or this app", E_FAIL);
  } else ownPid = strtoul(argv[2], nullptr, 10);

  ActivateFn activate = (ActivateFn)(void*)GetProcAddress(LoadLibraryW(L"mmdevapi.dll"), "ActivateAudioInterfaceAsync");
  if (!activate) return fail("ActivateAudioInterfaceAsync missing", E_NOTIMPL);

  std::map<unsigned long, std::unique_ptr<Source>> sources;
  std::map<unsigned long, ULONGLONG> failed;  // повтор не чаще раза в 15 секунд
  // проверяем заранее, что система вообще умеет такой захват
  {
    std::unique_ptr<Source> probe(new Source());
    hr = openSource(activate, byWindow ? windowPid : GetCurrentProcessId(), *probe);
    if (FAILED(hr)) return fail("capture", hr);
    if (byWindow) sources[windowPid] = std::move(probe);
  }

  _setmode(_fileno(stdout), _O_BINARY);
  CreateThread(nullptr, 0, watchParent, nullptr, 0, nullptr);
  fprintf(stderr, byWindow ? "mode window\nready\n" : "mode screen\nready\n");
  fflush(stderr);

  LARGE_INTEGER frequency, start, now;
  QueryPerformanceFrequency(&frequency);
  QueryPerformanceCounter(&start);
  long long written = 0;
  ULONGLONG scanned = 0;
  std::vector<int16_t> mix;
  for (;;) {
    Sleep(10);
    if (!byWindow && GetTickCount64() - scanned > 1000) {
      std::set<unsigned long> wanted = pickTargets(processes(), audibleProcesses(), ownPid);
      for (auto it = sources.begin(); it != sources.end(); )
        if (!wanted.count(it->first)) it = sources.erase(it); else ++it;
      for (auto pid : wanted) {
        if (sources.count(pid) || sources.size() >= 16) continue;
        if (failed.count(pid) && GetTickCount64() - failed[pid] < 15000) continue;
        std::unique_ptr<Source> source(new Source());
        if (SUCCEEDED(openSource(activate, pid, *source))) sources[pid] = std::move(source);
        else failed[pid] = GetTickCount64();
      }
      scanned = GetTickCount64();
    }
    for (auto it = sources.begin(); it != sources.end(); ) {
      if (SUCCEEDED(drain(*it->second))) ++it;
      else if (byWindow) return fail("read", E_FAIL);
      else it = sources.erase(it);
    }
    // выдаём ровно столько звука, сколько прошло времени; чего нет, то тишина
    QueryPerformanceCounter(&now);
    long long due = (now.QuadPart - start.QuadPart) * 48000 / frequency.QuadPart - written;
    if (due <= 0) continue;
    if (due > 4800) { written += due - 4800; due = 4800; }
    mix.assign((size_t)due * 2, 0);
    for (auto& entry : sources) {
      std::deque<int16_t>& fifo = entry.second->fifo;
      bool& primed = entry.second->primed;
      if (!primed && fifo.size() >= 3840) primed = true;  // 40 мс
      if (!primed) continue;
      if (fifo.size() < mix.size()) primed = false;
      for (size_t i = 0; i < mix.size() && !fifo.empty(); i++) {
        int v = mix[i] + fifo.front();
        mix[i] = (int16_t)(v > 32767 ? 32767 : v < -32768 ? -32768 : v);
        fifo.pop_front();
      }
    }
    written += due;
    fwrite(mix.data(), sizeof(int16_t), mix.size(), stdout);
    if (fflush(stdout) || ferror(stdout)) return 0;
  }
}
