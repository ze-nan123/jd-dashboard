/*
 * 更新器.exe
 * 定位安装目录下的 updater.ps1，隐藏调用 PowerShell 执行一次强制检查，
 * 结束后用 MessageBox 告诉用户结果与日志位置。
 */

#define UNICODE
#define _UNICODE
#define _WIN32_WINNT 0x0601

#include <windows.h>
#include <strsafe.h>

static BOOL file_exists(const wchar_t *p)
{
    DWORD a = GetFileAttributesW(p);
    return a != INVALID_FILE_ATTRIBUTES && !(a & FILE_ATTRIBUTE_DIRECTORY);
}

static void join_path(wchar_t *out, size_t cap, const wchar_t *dir, const wchar_t *name)
{
    size_t n = wcslen(dir);
    if (n > 0 && (dir[n - 1] == L'\\' || dir[n - 1] == L'/'))
        StringCchPrintfW(out, cap, L"%s%s", dir, name);
    else
        StringCchPrintfW(out, cap, L"%s\\%s", dir, name);
}

static void sys_error(DWORD code, wchar_t *out, size_t cap)
{
    wchar_t *buf = NULL;
    DWORD n = FormatMessageW(FORMAT_MESSAGE_ALLOCATE_BUFFER | FORMAT_MESSAGE_FROM_SYSTEM |
                                 FORMAT_MESSAGE_IGNORE_INSERTS,
                             NULL, code, MAKELANGID(LANG_NEUTRAL, SUBLANG_DEFAULT),
                             (LPWSTR)&buf, 0, NULL);
    if (n && buf) {
        StringCchCopyW(out, cap, buf);
        LocalFree(buf);
        size_t len = wcslen(out);
        while (len > 0 && (out[len - 1] == L'\r' || out[len - 1] == L'\n' || out[len - 1] == L' '))
            out[--len] = 0;
    } else {
        StringCchPrintfW(out, cap, L"错误码 %lu", (unsigned long)code);
    }
}

int WINAPI WinMain(HINSTANCE hInst, HINSTANCE hPrev, LPSTR lpCmdLine, int nShow)
{
    (void)hInst;
    (void)hPrev;
    (void)lpCmdLine;
    (void)nShow;

    wchar_t exeDir[MAX_PATH];
    DWORD n = GetModuleFileNameW(NULL, exeDir, MAX_PATH);
    if (n == 0 || n >= MAX_PATH) {
        MessageBoxW(NULL, L"无法获取程序所在目录。", L"京东自动化看板 · 更新器", MB_ICONERROR | MB_OK);
        return 1;
    }
    wchar_t *slash = wcsrchr(exeDir, L'\\');
    if (slash) *slash = 0;

    wchar_t script[MAX_PATH] = {0};
    wchar_t root[MAX_PATH] = {0};
    wchar_t checked[2048] = {0};

    wchar_t cand[MAX_PATH];
    join_path(cand, MAX_PATH, exeDir, L"updater.ps1");
    if (file_exists(cand)) {
        StringCchCopyW(script, MAX_PATH, cand);
        StringCchCopyW(root, MAX_PATH, exeDir);
    }
    if (!script[0]) {
        wchar_t parent[MAX_PATH];
        StringCchCopyW(parent, MAX_PATH, exeDir);
        wchar_t *ps = wcsrchr(parent, L'\\');
        if (ps) {
            *ps = 0;
            join_path(cand, MAX_PATH, parent, L"updater.ps1");
            if (file_exists(cand)) {
                StringCchCopyW(script, MAX_PATH, cand);
                StringCchCopyW(root, MAX_PATH, parent);
            }
        }
    }
    if (!script[0]) {
        wchar_t local[MAX_PATH];
        DWORD ln = GetEnvironmentVariableW(L"LOCALAPPDATA", local, MAX_PATH);
        if (ln > 0 && ln < MAX_PATH) {
            wchar_t base[MAX_PATH];
            join_path(base, MAX_PATH, local, L"JztDashboard");
            StringCchCatW(checked, 2048, L"\n  - ");
            StringCchCatW(checked, 2048, base);
            join_path(cand, MAX_PATH, base, L"updater.ps1");
            if (file_exists(cand)) {
                StringCchCopyW(script, MAX_PATH, cand);
                StringCchCopyW(root, MAX_PATH, base);
            }
        }
    }

    if (!script[0]) {
        wchar_t msg[4096];
        StringCchPrintfW(msg, 4096,
                         L"未找到 updater.ps1，无法执行更新检查。\n\n"
                         L"已检查：\n  - %s\n%s\n\n"
                         L"请先运行 updater 安装包中的 install-updater.ps1。",
                         exeDir, checked[0] ? checked : L"  - %LOCALAPPDATA%\\JztDashboard");
        MessageBoxW(NULL, msg, L"京东自动化看板 · 更新器", MB_ICONERROR | MB_OK);
        return 2;
    }

    wchar_t ps[MAX_PATH];
    DWORD sn = GetEnvironmentVariableW(L"SystemRoot", ps, MAX_PATH);
    if (sn == 0 || sn >= MAX_PATH)
        StringCchCopyW(ps, MAX_PATH, L"C:\\Windows");
    wchar_t psExe[MAX_PATH];
    join_path(psExe, MAX_PATH, ps, L"System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    if (!file_exists(psExe))
        StringCchCopyW(psExe, MAX_PATH, L"powershell.exe");

    wchar_t cmd[4096];
    StringCchPrintfW(cmd, 4096,
                     L"\"%s\" -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \"%s\" -Force -Quiet",
                     psExe, script);

    STARTUPINFOW si;
    PROCESS_INFORMATION pi;
    ZeroMemory(&si, sizeof(si));
    si.cb = sizeof(si);
    si.dwFlags = STARTF_USESHOWWINDOW;
    si.wShowWindow = SW_HIDE;
    ZeroMemory(&pi, sizeof(pi));

    BOOL ok = CreateProcessW(NULL, cmd, NULL, NULL, FALSE, CREATE_NO_WINDOW,
                             NULL, root[0] ? root : NULL, &si, &pi);
    if (!ok) {
        DWORD e = GetLastError();
        wchar_t emsg[512], msg[2048];
        sys_error(e, emsg, 512);
        StringCchPrintfW(msg, 2048,
                         L"启动 PowerShell 失败：\n%s\n\n脚本：\n%s",
                         emsg, script);
        MessageBoxW(NULL, msg, L"京东自动化看板 · 更新器", MB_ICONERROR | MB_OK);
        return 3;
    }

    WaitForSingleObject(pi.hProcess, INFINITE);
    DWORD code = 1;
    GetExitCodeProcess(pi.hProcess, &code);
    CloseHandle(pi.hProcess);
    CloseHandle(pi.hThread);

    wchar_t logPath[MAX_PATH];
    wchar_t localApp[MAX_PATH];
    DWORD lan = GetEnvironmentVariableW(L"LOCALAPPDATA", localApp, MAX_PATH);
    if (lan > 0 && lan < MAX_PATH) {
        wchar_t base[MAX_PATH];
        join_path(base, MAX_PATH, localApp, L"JztDashboard");
        join_path(logPath, MAX_PATH, base, L"logs\\update.log");
    } else {
        join_path(logPath, MAX_PATH, root, L"logs\\update.log");
    }

    wchar_t result[4096];
    if (code == 0) {
        StringCchPrintfW(result, 4096,
                         L"更新检查已完成。\n\n日志：\n%s\n\n"
                         L"如需修改更新源，请编辑：\n%%LOCALAPPDATA%%\\JztDashboard\\config\\update.json",
                         logPath);
        MessageBoxW(NULL, result, L"京东自动化看板 · 更新器", MB_ICONINFORMATION | MB_OK);
        return 0;
    }

    StringCchPrintfW(result, 4096,
                     L"更新检查失败（退出码 %lu）。\n\n日志：\n%s\n\n"
                     L"请查看日志；下一次启动看板时会再次提示。",
                     (unsigned long)code, logPath);
    MessageBoxW(NULL, result, L"京东自动化看板 · 更新器", MB_ICONERROR | MB_OK);
    return 4;
}
