#include "targets.h"
#include <cassert>
#include <cstdio>
int main() {
  ProcMap p = {
    {1, {0, L"explorer.exe"}},
    {10, {1, L"Discord.exe"}}, {11, {10, L"Discord.exe"}},
    {20, {1, L"GameStream.exe"}}, {21, {20, L"GameStream.exe"}},
    {30, {1, L"chrome.exe"}}, {31, {30, L"chrome.exe"}},
    {40, {1, L"launcher.exe"}}, {41, {40, L"game.exe"}},
    {50, {10, L"helper.exe"}},
  };
  typedef std::set<unsigned long> S;
  assert(pickTargets(p, {11, 21, 31, 41, 50}, 20) == (S{30, 41}));     // без Discord и себя
  assert(pickTargets(p, {40, 41}, 20) == (S{40}));                     // без двойной записи
  assert(pickTargets(p, {1, 31}, 20) == (S{30}));                      // explorer содержит запрещённые
  assert(pickTargets(p, {0, 999}, 20).empty());
  puts("targets: OK");
}
