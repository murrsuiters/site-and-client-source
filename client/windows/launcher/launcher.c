// ReggiesClient.exe: the Windows app. It shows the site (sign-in, games, avatar, friends, chat, settings: all of
// it, as the site has it) in a WebView2 window, and plays games with the native player instead of the site's
// in-browser engine:
//
//   1. The app marks every page with window.reggieNative. On the play page (client/web/boot.js), once the site's own
//      checks pass (signed in, age, Discord, 18+), the page posts {type: "play", placeId, memoryPages} to the app
//      instead of loading the engine.
//   2. The app takes that message only from the site's origin. It copies the site's cookies (the session too,
//      which pages can't read but the app can) into the player's cookie file, closes the web view (its browser
//      processes exit, so their memory is the game's), hides its window and starts reggie-player.exe with no
//      console. The player's log goes to %LOCALAPPDATA%\.reggies-client\player.log.
//   3. When the player exits (Leave, or the window closed), the app shows the site again.
//
//   ReggiesClient.exe [--site URL]     (default https://reggies-client.com; http://localhost:8080 for a local server)
#define COBJMACROS
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <shellapi.h>
#include <stdio.h>
#include <stdlib.h>
#include <wchar.h>
#include "WebView2.h"
#include <cpuid.h>
#include <stdbool.h>

#define WM_APP_PLAYER_DONE (WM_APP + 1)
#define WM_APP_START_PLAYER (WM_APP + 2)

static HWND g_hwnd;
static ICoreWebView2Environment* g_env;
static ICoreWebView2Controller* g_ctrl;
static ICoreWebView2* g_view;
static wchar_t g_dir[MAX_PATH];   // the client folder beside ReggiesClient.exe: the player, the DLLs, webclient
static wchar_t g_data[MAX_PATH];  // %LOCALAPPDATA%\.reggies-client (the player's data folder too)
static wchar_t g_site[512] = L"https://reggies-client.com";
static wchar_t g_next_url[2048];
static int g_place, g_pages;
static HANDLE g_player;

typedef HRESULT(STDAPICALLTYPE* CreateEnvFn)(PCWSTR, PCWSTR, ICoreWebView2EnvironmentOptions*,
                                             ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler*);
static CreateEnvFn g_create_env;

static void start_webview(const wchar_t* url);
static void start_player(void);

static void fail(const wchar_t* what, HRESULT hr) {
  wchar_t msg[600];
  swprintf(msg, 600, L"%ls (error 0x%08lx).", what, (unsigned long)hr);
  MessageBoxW(g_hwnd, msg, L"Reggie's Client", MB_ICONERROR);
}

// Is this URL on the site? (https://reggies-client.com or https://reggies-client.com/...)
static BOOL on_site(const wchar_t* url) {
  size_t n = wcslen(g_site);
  return url && !_wcsnicmp(url, g_site, n) && (url[n] == 0 || url[n] == L'/' || url[n] == L'?' || url[n] == L'#');
}

// ---- COM callbacks: one static object per handler; the app keeps them for its whole life ----
static HRESULT STDMETHODCALLTYPE h_query(void* self, REFIID riid, void** out) { *out = self; return S_OK; }
static ULONG STDMETHODCALLTYPE h_ref(void* self) { return 1; }

static void close_webview(void) {
  if (g_ctrl) {
    ICoreWebView2Controller_Close(g_ctrl);
    ICoreWebView2Controller_Release(g_ctrl);
  }
  if (g_view) ICoreWebView2_Release(g_view);
  if (g_env) ICoreWebView2Environment_Release(g_env);
  g_ctrl = NULL;
  g_view = NULL;
  g_env = NULL;
}

static void fit(void) {
  if (!g_ctrl) return;
  RECT rc;
  GetClientRect(g_hwnd, &rc);
  ICoreWebView2Controller_put_Bounds(g_ctrl, rc);
}

// The cookies, in the Netscape cookie-file format curl reads (the player's net.c: <data>\cookies.txt).
static char* utf8(const wchar_t* w) {
  int n = WideCharToMultiByte(CP_UTF8, 0, w ? w : L"", -1, NULL, 0, NULL, NULL);
  char* s = malloc(n > 0 ? n : 1);
  if (n > 0) WideCharToMultiByte(CP_UTF8, 0, w ? w : L"", -1, s, n, NULL, NULL);
  else s[0] = 0;
  return s;
}

static HRESULT STDMETHODCALLTYPE cookies_done(ICoreWebView2GetCookiesCompletedHandler* self, HRESULT hr,
                                              ICoreWebView2CookieList* list) {
  if (FAILED(hr) || !list) {
    fail(L"Couldn't read your sign-in from the site", hr);
    return S_OK;
  }
  wchar_t path[MAX_PATH + 32];
  swprintf(path, MAX_PATH + 32, L"%ls\\cookies.txt", g_data);
  FILE* f = _wfopen(path, L"wb");
  if (!f) {
    fail(L"Couldn't write the player's cookie file", HRESULT_FROM_WIN32(GetLastError()));
    return S_OK;
  }
  fputs("# Netscape HTTP Cookie File\n# Written by ReggiesClient.exe for the player.\n", f);
  UINT n = 0;
  ICoreWebView2CookieList_get_Count(list, &n);
  for (UINT i = 0; i < n; i++) {
    ICoreWebView2Cookie* c = NULL;
    if (FAILED(ICoreWebView2CookieList_GetValueAtIndex(list, i, &c)) || !c) continue;
    LPWSTR wname = NULL, wvalue = NULL, wdomain = NULL, wpath = NULL;
    BOOL http_only = FALSE, secure = FALSE, session = TRUE;
    double expires = 0;
    ICoreWebView2Cookie_get_Name(c, &wname);
    ICoreWebView2Cookie_get_Value(c, &wvalue);
    ICoreWebView2Cookie_get_Domain(c, &wdomain);
    ICoreWebView2Cookie_get_Path(c, &wpath);
    ICoreWebView2Cookie_get_IsHttpOnly(c, &http_only);
    ICoreWebView2Cookie_get_IsSecure(c, &secure);
    ICoreWebView2Cookie_get_IsSession(c, &session);
    ICoreWebView2Cookie_get_Expires(c, &expires);
    char *name = utf8(wname), *value = utf8(wvalue), *domain = utf8(wdomain), *cpath = utf8(wpath);
    fprintf(f, "%s%s\t%s\t%s\t%s\t%lld\t%s\t%s\n", http_only ? "#HttpOnly_" : "", domain,
            domain[0] == '.' ? "TRUE" : "FALSE", cpath[0] ? cpath : "/", secure ? "TRUE" : "FALSE",
            session || expires <= 0 ? 0LL : (long long)expires, name, value);
    free(name), free(value), free(domain), free(cpath);
    CoTaskMemFree(wname), CoTaskMemFree(wvalue), CoTaskMemFree(wdomain), CoTaskMemFree(wpath);
    ICoreWebView2Cookie_Release(c);
  }
  fclose(f);
  // (from the message loop: the web view is closed then, not inside its own callback)
  PostMessageW(g_hwnd, WM_APP_START_PLAYER, 0, 0);
  return S_OK;
}
static ICoreWebView2GetCookiesCompletedHandlerVtbl cookies_vtbl = {
    (void*)h_query, (void*)h_ref, (void*)h_ref, cookies_done};
static ICoreWebView2GetCookiesCompletedHandler cookies_handler = {&cookies_vtbl};

// A number after "key": in the page's JSON message ({"type":"play","placeId":1,"memoryPages":32768}).
static long json_int(const wchar_t* json, const wchar_t* key) {
  wchar_t pat[64];
  swprintf(pat, 64, L"\"%ls\":", key);
  const wchar_t* p = wcsstr(json, pat);
  if (!p) return 0;
  p += wcslen(pat);
  while (*p == L' ' || *p == L'"') p++;
  return wcstol(p, NULL, 10);
}

static HRESULT STDMETHODCALLTYPE message(ICoreWebView2WebMessageReceivedEventHandler* self, ICoreWebView2* sender,
                                         ICoreWebView2WebMessageReceivedEventArgs* args) {
  LPWSTR source = NULL, json = NULL;
  ICoreWebView2WebMessageReceivedEventArgs_get_Source(args, &source);
  BOOL trusted = on_site(source);
  CoTaskMemFree(source);
  if (!trusted || g_player) return S_OK;
  if (FAILED(ICoreWebView2WebMessageReceivedEventArgs_get_WebMessageAsJson(args, &json)) || !json) return S_OK;
  if (wcsstr(json, L"\"type\":\"play\"")) {
    g_place = (int)json_int(json, L"placeId");
    g_pages = (int)json_int(json, L"memoryPages");
    if (g_place > 0) {
      ICoreWebView2_2* v2 = NULL;
      ICoreWebView2CookieManager* cookies = NULL;
      if (SUCCEEDED(ICoreWebView2_QueryInterface(g_view, &IID_ICoreWebView2_2, (void**)&v2)) && v2 &&
          SUCCEEDED(ICoreWebView2_2_get_CookieManager(v2, &cookies)) && cookies) {
        ICoreWebView2CookieManager_GetCookies(cookies, g_site, &cookies_handler);
        ICoreWebView2CookieManager_Release(cookies);
      } else {
        fail(L"This version of WebView2 can't hand your sign-in to the player; update Microsoft Edge", E_NOINTERFACE);
      }
      if (v2) ICoreWebView2_2_Release(v2);
    }
  }
  CoTaskMemFree(json);
  return S_OK;
}
static ICoreWebView2WebMessageReceivedEventHandlerVtbl message_vtbl = {
    (void*)h_query, (void*)h_ref, (void*)h_ref, message};
static ICoreWebView2WebMessageReceivedEventHandler message_handler = {&message_vtbl};

// A link that opens a new window: the site's own pages stay in the app, anything else opens in the browser.
static HRESULT STDMETHODCALLTYPE new_window(ICoreWebView2NewWindowRequestedEventHandler* self, ICoreWebView2* sender,
                                            ICoreWebView2NewWindowRequestedEventArgs* args) {
  LPWSTR uri = NULL;
  ICoreWebView2NewWindowRequestedEventArgs_get_Uri(args, &uri);
  ICoreWebView2NewWindowRequestedEventArgs_put_Handled(args, TRUE);
  if (uri && on_site(uri)) ICoreWebView2_Navigate(g_view, uri);
  else if (uri && (!_wcsnicmp(uri, L"https://", 8) || !_wcsnicmp(uri, L"http://", 7)))
    ShellExecuteW(NULL, L"open", uri, NULL, NULL, SW_SHOWNORMAL);
  CoTaskMemFree(uri);
  return S_OK;
}
static ICoreWebView2NewWindowRequestedEventHandlerVtbl new_window_vtbl = {
    (void*)h_query, (void*)h_ref, (void*)h_ref, new_window};
static ICoreWebView2NewWindowRequestedEventHandler new_window_handler = {&new_window_vtbl};

// The page's title in the window's title bar.
static HRESULT STDMETHODCALLTYPE title_changed(ICoreWebView2DocumentTitleChangedEventHandler* self,
                                               ICoreWebView2* sender, IUnknown* args) {
  LPWSTR title = NULL;
  if (SUCCEEDED(ICoreWebView2_get_DocumentTitle(sender, &title)) && title) {
    SetWindowTextW(g_hwnd, title[0] ? title : L"Reggie's Client");
    CoTaskMemFree(title);
  }
  return S_OK;
}
static ICoreWebView2DocumentTitleChangedEventHandlerVtbl title_vtbl = {
    (void*)h_query, (void*)h_ref, (void*)h_ref, title_changed};
static ICoreWebView2DocumentTitleChangedEventHandler title_handler = {&title_vtbl};

static HRESULT STDMETHODCALLTYPE controller_done(ICoreWebView2CreateCoreWebView2ControllerCompletedHandler* self,
                                                 HRESULT hr, ICoreWebView2Controller* ctrl) {
  if (FAILED(hr) || !ctrl) {
    fail(L"Couldn't open the site's window", hr);
    return S_OK;
  }
  g_ctrl = ctrl;
  ICoreWebView2Controller_AddRef(ctrl);
  ICoreWebView2Controller_get_CoreWebView2(ctrl, &g_view);
  fit();
  ICoreWebView2Settings* settings = NULL;
  if (SUCCEEDED(ICoreWebView2_get_Settings(g_view, &settings)) && settings) {
    ICoreWebView2Settings_put_IsStatusBarEnabled(settings, FALSE);
    ICoreWebView2Settings_put_IsZoomControlEnabled(settings, TRUE);
    ICoreWebView2Settings_Release(settings);
  }
  ICoreWebView2_AddScriptToExecuteOnDocumentCreated(g_view, L"window.reggieNative = Object.freeze({ version: 1 });", NULL);
  EventRegistrationToken token;
  ICoreWebView2_add_WebMessageReceived(g_view, &message_handler, &token);
  ICoreWebView2_add_NewWindowRequested(g_view, &new_window_handler, &token);
  ICoreWebView2_add_DocumentTitleChanged(g_view, &title_handler, &token);
  ICoreWebView2_Navigate(g_view, g_next_url);
  return S_OK;
}
static ICoreWebView2CreateCoreWebView2ControllerCompletedHandlerVtbl controller_vtbl = {
    (void*)h_query, (void*)h_ref, (void*)h_ref, controller_done};
static ICoreWebView2CreateCoreWebView2ControllerCompletedHandler controller_handler = {&controller_vtbl};

static void no_runtime(HRESULT hr) {
  wchar_t msg[600];
  swprintf(msg, 600,
           L"Reggie's Client needs the Microsoft Edge WebView2 Runtime, which comes with Windows 11 and most Windows 10 "
           L"PCs, and it isn't working here (error 0x%08lx).\n\nOpen Microsoft's download page?",
           (unsigned long)hr);
  if (MessageBoxW(g_hwnd, msg, L"Reggie's Client", MB_YESNO | MB_ICONERROR) == IDYES)
    ShellExecuteW(NULL, L"open", L"https://go.microsoft.com/fwlink/p/?LinkId=2124703", NULL, NULL, SW_SHOWNORMAL);
  PostQuitMessage(1);
}

static HRESULT STDMETHODCALLTYPE environment_done(ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler* self,
                                                  HRESULT hr, ICoreWebView2Environment* env) {
  if (FAILED(hr) || !env) {
    no_runtime(hr);
    return S_OK;
  }
  g_env = env;
  ICoreWebView2Environment_AddRef(env);
  hr = ICoreWebView2Environment_CreateCoreWebView2Controller(env, g_hwnd, &controller_handler);
  if (FAILED(hr)) fail(L"Couldn't open the site's window", hr);
  return S_OK;
}
static ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandlerVtbl environment_vtbl = {
    (void*)h_query, (void*)h_ref, (void*)h_ref, environment_done};
static ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler environment_handler = {&environment_vtbl};

static void start_webview(const wchar_t* url) {
  swprintf(g_next_url, 2048, L"%ls", url);
  wchar_t profile[MAX_PATH + 16];
  swprintf(profile, MAX_PATH + 16, L"%ls\\webview", g_data);
  HRESULT hr = g_create_env(NULL, profile, NULL, &environment_handler);
  if (FAILED(hr)) no_runtime(hr);
}

// ---- the player ----
static DWORD WINAPI wait_player(void* process) {
  WaitForSingleObject(process, INFINITE);
  DWORD code = 0;
  GetExitCodeProcess(process, &code);
  // The last line of the log: how the player ended (0 = left or closed; 0xc0000005 = crash; 1 = ended from outside).
  wchar_t log[MAX_PATH + 32];
  swprintf(log, MAX_PATH + 32, L"%ls\\player.log", g_data);
  HANDLE f = CreateFileW(log, FILE_APPEND_DATA, FILE_SHARE_READ | FILE_SHARE_WRITE, NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
  if (f != INVALID_HANDLE_VALUE) {
    char line[64];
    DWORD wrote;
    int n = snprintf(line, sizeof line, "[launcher] the player ended with code 0x%08lx\r\n", (unsigned long)code);
    WriteFile(f, line, (DWORD)n, &wrote, NULL);
    CloseHandle(f);
  }
  PostMessageW(g_hwnd, WM_APP_PLAYER_DONE, code, 0);
  return 0;
}

// x86-64-v3 (AVX2, FMA, BMI1/2, F16C, LZCNT, MOVBE) with the OS saving the AVX registers: the processors
// reggie-player-avx2.exe's engine was compiled for (build-c.sh MARCH=x86-64-v3).
static bool has_x86_64_v3(void) {
  unsigned a, b, c, d;
  if (!__get_cpuid(1, &a, &b, &c, &d)) return false;
  bool fma = c & (1u << 12), movbe = c & (1u << 22), osxsave = c & (1u << 27), avx = c & (1u << 28), f16c = c & (1u << 29);
  if (!(fma && movbe && osxsave && avx && f16c)) return false;
  unsigned lo, hi;
  __asm__ volatile("xgetbv" : "=a"(lo), "=d"(hi) : "c"(0));
  if ((lo & 6) != 6) return false;  // XMM and YMM state
  if (!__get_cpuid_count(7, 0, &a, &b, &c, &d)) return false;
  bool bmi1 = b & (1u << 3), avx2 = b & (1u << 5), bmi2 = b & (1u << 8);
  if (!__get_cpuid(0x80000001, &a, &b, &c, &d)) return false;
  bool lzcnt = c & (1u << 5);
  return bmi1 && avx2 && bmi2 && lzcnt;
}

// The faster build when this processor can run it and it is there, else the one for every 64-bit processor.
static const wchar_t* player_exe(void) {
  wchar_t path[MAX_PATH + 64];
  swprintf(path, MAX_PATH + 64, L"%ls\\reggie-player-avx2.exe", g_dir);
  if (has_x86_64_v3() && GetFileAttributesW(path) != INVALID_FILE_ATTRIBUTES) return L"reggie-player-avx2.exe";
  return L"reggie-player.exe";
}

static void start_player(void) {
  if (g_player) return;
  wchar_t cmd[2048], log[MAX_PATH + 32];
  int n = swprintf(cmd, 2048, L"\"%ls\\%ls\" --base \"%ls\" --place %d", g_dir, player_exe(), g_site, g_place);
  if (g_pages > 0 && n > 0) swprintf(cmd + n, 2048 - n, L" --pages %d", g_pages);
  swprintf(log, MAX_PATH + 32, L"%ls\\player.log", g_data);
  SECURITY_ATTRIBUTES sa = {sizeof sa, NULL, TRUE};
  HANDLE out = CreateFileW(log, GENERIC_WRITE, FILE_SHARE_READ, &sa, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
  STARTUPINFOW si = {.cb = sizeof si};
  if (out != INVALID_HANDLE_VALUE) {
    si.dwFlags = STARTF_USESTDHANDLES;
    si.hStdOutput = si.hStdError = out;
  }
  PROCESS_INFORMATION pi;
  BOOL ok = CreateProcessW(NULL, cmd, NULL, NULL, out != INVALID_HANDLE_VALUE, CREATE_NO_WINDOW, NULL, g_dir, &si, &pi);
  if (out != INVALID_HANDLE_VALUE) CloseHandle(out);
  if (!ok) {
    fail(L"Couldn't start the game (keep the client folder beside ReggiesClient.exe)",
         HRESULT_FROM_WIN32(GetLastError()));
    return;
  }
  CloseHandle(pi.hThread);
  g_player = pi.hProcess;
  // The site's browser processes exit, so their memory is the game's; the site comes back after the game.
  close_webview();
  ShowWindow(g_hwnd, SW_HIDE);
  HANDLE waiter = CreateThread(NULL, 0, wait_player, g_player, 0, NULL);
  if (waiter) CloseHandle(waiter);
}

static LRESULT CALLBACK window_proc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
  switch (msg) {
    case WM_SIZE: fit(); return 0;
    case WM_APP_START_PLAYER: start_player(); return 0;
    case WM_APP_PLAYER_DONE: {
      CloseHandle(g_player);
      g_player = NULL;
      ShowWindow(hwnd, SW_SHOW);
      SetForegroundWindow(hwnd);
      wchar_t home[600];
      swprintf(home, 600, L"%ls/", g_site);
      start_webview(home);
      if (wp != 0) {
        wchar_t msgtext[MAX_PATH + 200];
        swprintf(msgtext, MAX_PATH + 200,
                 L"The game closed unexpectedly (code 0x%08lX). Its log is %ls\\player.log; send it to us if it keeps happening.",
                 (unsigned long)wp, g_data);
        MessageBoxW(hwnd, msgtext, L"Reggie's Client", MB_ICONWARNING);
      }
      return 0;
    }
    case WM_DESTROY: PostQuitMessage(0); return 0;
  }
  return DefWindowProcW(hwnd, msg, wp, lp);
}

int WINAPI wWinMain(HINSTANCE inst, HINSTANCE prev, PWSTR cmdline, int show) {
  int argc = 0;
  wchar_t** argv = CommandLineToArgvW(GetCommandLineW(), &argc);
  for (int i = 1; argv && i < argc; i++)
    if (!wcscmp(argv[i], L"--site") && i + 1 < argc) {
      swprintf(g_site, 512, L"%ls", argv[++i]);
      size_t n = wcslen(g_site);
      while (n && g_site[n - 1] == L'/') g_site[--n] = 0;
    }
  if (argv) LocalFree(argv);

  GetModuleFileNameW(NULL, g_dir, MAX_PATH);
  wchar_t* slash = wcsrchr(g_dir, L'\\');
  if (slash) *slash = 0;
  if (wcslen(g_dir) + 8 < MAX_PATH) wcscat(g_dir, L"\\client");
  const wchar_t* local = _wgetenv(L"LOCALAPPDATA");
  swprintf(g_data, MAX_PATH, L"%ls\\.reggies-client", local ? local : g_dir);
  CreateDirectoryW(g_data, NULL);

  wchar_t loader[MAX_PATH + 32];
  swprintf(loader, MAX_PATH + 32, L"%ls\\WebView2Loader.dll", g_dir);
  HMODULE wv2 = LoadLibraryW(loader);
  g_create_env = wv2 ? (CreateEnvFn)(void*)GetProcAddress(wv2, "CreateCoreWebView2EnvironmentWithOptions") : NULL;
  if (!g_create_env) {
    MessageBoxW(NULL, L"The client folder is missing: unzip the whole zip and keep the client folder beside ReggiesClient.exe.",
                L"Reggie's Client", MB_ICONERROR);
    return 1;
  }
  CoInitializeEx(NULL, COINIT_APARTMENTTHREADED);
  SetProcessDPIAware();

  WNDCLASSEXW wc = {.cbSize = sizeof wc, .lpfnWndProc = window_proc, .hInstance = inst,
                    .hCursor = LoadCursor(NULL, IDC_ARROW), .hbrBackground = (HBRUSH)(COLOR_WINDOW + 1),
                    .lpszClassName = L"ReggiesClient",
                    .hIcon = LoadIconW(inst, MAKEINTRESOURCEW(1))};
  RegisterClassExW(&wc);
  g_hwnd = CreateWindowExW(0, L"ReggiesClient", L"Reggie's Client", WS_OVERLAPPEDWINDOW, CW_USEDEFAULT, CW_USEDEFAULT,
                           1280, 800, NULL, NULL, inst, NULL);
  ShowWindow(g_hwnd, show);
  UpdateWindow(g_hwnd);
  wchar_t home[600];
  swprintf(home, 600, L"%ls/", g_site);
  start_webview(home);

  MSG m;
  while (GetMessageW(&m, NULL, 0, 0) > 0) {
    TranslateMessage(&m);
    DispatchMessageW(&m);
  }
  close_webview();
  CoUninitialize();
  return 0;
}
