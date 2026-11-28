// Какие процессы записывать в режиме «весь экран»: всех, кто выводит звук,
// кроме Discord и самого приложения (иначе чужие трансляции вернутся эхом).
#pragma once
#include <map>
#include <set>
#include <string>
#include <vector>
#include <cwctype>

struct Proc { unsigned long parent; std::wstring name; };
typedef std::map<unsigned long, Proc> ProcMap;

static inline std::wstring lower(std::wstring s) {
  for (auto& c : s) c = (wchar_t)std::towlower(c);
  return s;
}
static inline bool isDiscordName(const std::wstring& n) {
  std::wstring l = lower(n);
  return l == L"discord.exe" || l == L"discordptb.exe" || l == L"discordcanary.exe";
}

// является ли pid самим ancestor или его потомком
static inline bool within(const ProcMap& procs, unsigned long pid, unsigned long ancestor) {
  std::set<unsigned long> seen;
  while (pid && seen.insert(pid).second) {
    if (pid == ancestor) return true;
    auto it = procs.find(pid);
    if (it == procs.end()) return false;
    pid = it->second.parent;
  }
  return false;
}

static inline std::set<unsigned long> pickTargets(const ProcMap& procs, const std::set<unsigned long>& audible, unsigned long ownPid) {
  std::vector<unsigned long> banned;
  banned.push_back(ownPid);
  for (auto& p : procs) if (isDiscordName(p.second.name)) banned.push_back(p.first);

  auto excluded = [&](unsigned long pid) {
    for (auto b : banned) if (within(procs, pid, b)) return true;
    return false;
  };
  // захват идёт вместе с дочерними процессами: в дереве не должно быть запрещённых
  auto containsBanned = [&](unsigned long pid) {
    for (auto b : banned) if (within(procs, b, pid)) return true;
    return false;
  };

  std::set<unsigned long> roots;
  for (auto pid : audible) {
    if (!pid || !procs.count(pid) || excluded(pid)) continue;
    // поднимаемся к главному процессу той же программы (как у браузеров)
    unsigned long root = pid;
    std::set<unsigned long> seen;
    while (seen.insert(root).second) {
      auto parent = procs.find(procs.at(root).parent);
      if (parent == procs.end() || lower(parent->second.name) != lower(procs.at(root).name)) break;
      if (containsBanned(parent->first)) break;
      root = parent->first;
    }
    if (!containsBanned(root)) roots.insert(root);
  }
  // вложенные деревья записали бы один звук дважды
  std::set<unsigned long> result;
  for (auto pid : roots) {
    bool nested = false;
    for (auto other : roots) if (other != pid && within(procs, pid, other)) nested = true;
    if (!nested) result.insert(pid);
  }
  return result;
}
