// Следит за одной клавишей для режима «нажми и говори»: печатает 1 (нажата) и 0 (отпущена).
//   keywatch <код клавиши Windows>
#include <windows.h>
#include <stdio.h>
#include <stdlib.h>

// родитель закрыл stdin — завершаемся
static DWORD WINAPI watchParent(LPVOID) {
  char b[16]; DWORD n;
  while (ReadFile(GetStdHandle(STD_INPUT_HANDLE), b, sizeof(b), &n, nullptr) && n) {}
  ExitProcess(0);
}

int main(int argc, char** argv) {
  int key = argc > 1 ? atoi(argv[1]) : 0;
  if (key < 1 || key > 254) return 2;
  CreateThread(nullptr, 0, watchParent, nullptr, 0, nullptr);
  bool was = false;
  for (;;) {
    bool down = (GetAsyncKeyState(key) & 0x8000) != 0;
    if (down != was) {
      was = down;
      puts(down ? "1" : "0");
      if (fflush(stdout)) return 0;
    }
    Sleep(10);
  }
}
