/*
 * 创建看板图标.exe
 * 单文件 Win32 程序：定位安装目录，在桌面创建「京东自动化看板」快捷方式，
 * 并把旧工程「京东推广自动化」图标改名为「京东推广自动化（旧）」。
 *
 * 构建：见同目录 build.sh（x86_64-w64-mingw32-gcc -mwindows -O2 -s）
 */

#define UNICODE
#define _UNICODE
#define _WIN32_WINNT 0x0601

#include <windows.h>
#include <shlobj.h>
#include <strsafe.h>

#define APP_NAME   L"京东自动化看板"
#define OLD_KEY    L"京东推广自动化"
#define OLD_SUFFIX L"（旧）"
#define VERSION_FILE L"VERSION.txt"

static BOOL file_exists(const wchar_t *p)
{
    DWORD a = GetFileAttributesW(p);
    return a != INVALID_FILE_ATTRIBUTES && !(a & FILE_ATTRIBUTE_DIRECTORY);
}

static BOOL dir_exists(const wchar_t *p)
{
    DWORD a = GetFileAttributesW(p);
    return a != INVALID_FILE_ATTRIBUTES && (a & FILE_ATTRIBUTE_DIRECTORY);
}

static void path_join(wchar_t *out, size_t cap, const wchar_t *dir, const wchar_t *name)
{
    size_t n = wcslen(dir);
    if (n > 0 && (dir[n - 1] == L'\\' || dir[n - 1] == L'/'))
        StringCchPrintfW(out, cap, L"%s%s", dir, name);
    else
        StringCchPrintfW(out, cap, L"%s\\%s", dir, name);
}

static void append_checked(wchar_t *checked, size_t cap, const wchar_t *path)
{
    if (checked[0])
        StringCchCatW(checked, cap, L"\n");
    StringCchCatW(checked, cap, L"  - ");
    StringCchCatW(checked, cap, path);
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

static BOOL is_install_dir(const wchar_t *dir)
{
    wchar_t p[MAX_PATH];
    if (!dir_exists(dir))
        return FALSE;
    path_join(p, MAX_PATH, dir, L"启动.exe");
    if (file_exists(p))
        return TRUE;
    path_join(p, MAX_PATH, dir, L"server\\server.js");
    return file_exists(p);
}

static BOOL get_desktop(wchar_t *out, size_t cap)
{
    if (SUCCEEDED(SHGetFolderPathW(NULL, CSIDL_DESKTOPDIRECTORY, NULL,
                                   SHGFP_TYPE_CURRENT, out)) && out[0])
        return TRUE;

    wchar_t up[MAX_PATH];
    DWORD n = GetEnvironmentVariableW(L"USERPROFILE", up, MAX_PATH);
    if (n > 0 && n < MAX_PATH) {
        StringCchPrintfW(out, cap, L"%s\\Desktop", up);
        return TRUE;
    }
    return FALSE;
}

/* 依次检查 %LOCALAPPDATA%\JztDashboard 与桌面一级子目录 */
static BOOL find_install(wchar_t *out, size_t cap, wchar_t *checked, size_t ccap)
{
    wchar_t local[MAX_PATH];
    DWORD n = GetEnvironmentVariableW(L"LOCALAPPDATA", local, MAX_PATH);
    if (n > 0 && n < MAX_PATH) {
        wchar_t cand[MAX_PATH];
        path_join(cand, MAX_PATH, local, L"JztDashboard");
        append_checked(checked, ccap, cand);
        if (is_install_dir(cand)) {
            StringCchCopyW(out, cap, cand);
            return TRUE;
        }
    }

    wchar_t desktop[MAX_PATH];
    if (!get_desktop(desktop, MAX_PATH))
        return FALSE;

    wchar_t pat[MAX_PATH];
    path_join(pat, MAX_PATH, desktop, L"*");
    WIN32_FIND_DATAW fd;
    HANDLE h = FindFirstFileW(pat, &fd);
    if (h == INVALID_HANDLE_VALUE)
        return FALSE;

    do {
        if (!(fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY))
            continue;
        if (wcscmp(fd.cFileName, L".") == 0 || wcscmp(fd.cFileName, L"..") == 0)
            continue;

        wchar_t cand[MAX_PATH];
        path_join(cand, MAX_PATH, desktop, fd.cFileName);
        append_checked(checked, ccap, cand);
        if (is_install_dir(cand)) {
            FindClose(h);
            StringCchCopyW(out, cap, cand);
            return TRUE;
        }
    } while (FindNextFileW(h, &fd));

    FindClose(h);
    return FALSE;
}

static BOOL link_target(const wchar_t *lnk, wchar_t *target, size_t tc,
                        wchar_t *args, size_t ac)
{
    IShellLinkW *psl = NULL;
    IPersistFile *ppf = NULL;
    BOOL ok = FALSE;

    if (target && tc) target[0] = 0;
    if (args && ac) args[0] = 0;

    HRESULT hr = CoCreateInstance(&CLSID_ShellLink, NULL, CLSCTX_INPROC_SERVER,
                                  &IID_IShellLinkW, (void **)&psl);
    if (FAILED(hr))
        return FALSE;

    hr = psl->lpVtbl->QueryInterface(psl, &IID_IPersistFile, (void **)&ppf);
    if (SUCCEEDED(hr)) {
        hr = ppf->lpVtbl->Load(ppf, lnk, STGM_READ);
        if (SUCCEEDED(hr)) {
            if (target && tc)
                psl->lpVtbl->GetPath(psl, target, (int)tc, NULL, 0);
            if (args && ac)
                psl->lpVtbl->GetArguments(psl, args, (int)ac);
            ok = TRUE;
        }
        ppf->lpVtbl->Release(ppf);
    }
    psl->lpVtbl->Release(psl);
    return ok;
}

static HRESULT create_link(const wchar_t *lnk, const wchar_t *target,
                           const wchar_t *workdir, const wchar_t *icon,
                           const wchar_t *desc)
{
    IShellLinkW *psl = NULL;
    IPersistFile *ppf = NULL;
    HRESULT hr = CoCreateInstance(&CLSID_ShellLink, NULL, CLSCTX_INPROC_SERVER,
                                  &IID_IShellLinkW, (void **)&psl);
    if (FAILED(hr))
        return hr;

    psl->lpVtbl->SetPath(psl, target);
    psl->lpVtbl->SetWorkingDirectory(psl, workdir);
    psl->lpVtbl->SetDescription(psl, desc);
    psl->lpVtbl->SetIconLocation(psl, icon, 0);

    hr = psl->lpVtbl->QueryInterface(psl, &IID_IPersistFile, (void **)&ppf);
    if (SUCCEEDED(hr)) {
        hr = ppf->lpVtbl->Save(ppf, lnk, TRUE);
        ppf->lpVtbl->Release(ppf);
    }
    psl->lpVtbl->Release(psl);
    return hr;
}

/* 旧图标改名而不是删除；返回改了几条 */
static int rename_old_icons(const wchar_t *desktop, const wchar_t *our_lnk,
                            wchar_t *note, size_t ncap)
{
    wchar_t pat[MAX_PATH];
    path_join(pat, MAX_PATH, desktop, L"*.lnk");

    WIN32_FIND_DATAW fd;
    HANDLE h = FindFirstFileW(pat, &fd);
    if (h == INVALID_HANDLE_VALUE)
        return 0;

    wchar_t names[128][MAX_PATH];
    int count = 0;
    do {
        if (fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY)
            continue;
        if (count >= 128)
            break;
        StringCchCopyW(names[count], MAX_PATH, fd.cFileName);
        count++;
    } while (FindNextFileW(h, &fd));
    FindClose(h);

    int renamed = 0;
    for (int i = 0; i < count; i++) {
        wchar_t full[MAX_PATH];
        path_join(full, MAX_PATH, desktop, names[i]);
        if (_wcsicmp(full, our_lnk) == 0)
            continue;

        wchar_t base[MAX_PATH];
        StringCchCopyW(base, MAX_PATH, names[i]);
        wchar_t *dot = wcsrchr(base, L'.');
        if (dot)
            *dot = 0;
        if (wcsstr(base, OLD_SUFFIX))
            continue;

        BOOL is_old = wcsstr(base, OLD_KEY) != NULL;
        if (!is_old) {
            wchar_t target[MAX_PATH], args[MAX_PATH];
            if (link_target(full, target, MAX_PATH, args, MAX_PATH)) {
                if (wcsstr(target, L"jd.ps1") || wcsstr(args, L"jd.ps1") ||
                    wcsstr(target, L"8765") || wcsstr(args, L"8765"))
                    is_old = TRUE;
            }
        }
        if (!is_old)
            continue;

        wchar_t newbase[MAX_PATH];
        StringCchPrintfW(newbase, MAX_PATH, L"%s%s", OLD_KEY, OLD_SUFFIX);

        wchar_t newname[MAX_PATH], newfull[MAX_PATH];
        StringCchPrintfW(newname, MAX_PATH, L"%s.lnk", newbase);
        path_join(newfull, MAX_PATH, desktop, newname);
        int k = 2;
        while (file_exists(newfull) && k < 100) {
            StringCchPrintfW(newname, MAX_PATH, L"%s%d.lnk", newbase, k);
            path_join(newfull, MAX_PATH, desktop, newname);
            k++;
        }

        if (note[0])
            StringCchCatW(note, ncap, L"\n");
        if (MoveFileW(full, newfull)) {
            renamed++;
            StringCchCatW(note, ncap, L"旧图标已改名为：");
            StringCchCatW(note, ncap, newname);
        } else {
            StringCchCatW(note, ncap, L"旧图标改名失败（未删除）：");
            StringCchCatW(note, ncap, names[i]);
        }
    }
    return renamed;
}

static void read_version(const wchar_t *dir, wchar_t *out, size_t cap)
{
    wchar_t path[MAX_PATH];
    path_join(path, MAX_PATH, dir, VERSION_FILE);

    HANDLE h = CreateFileW(path, GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE,
                           NULL, OPEN_EXISTING, 0, NULL);
    if (h == INVALID_HANDLE_VALUE) {
        StringCchCopyW(out, cap, L"未找到 VERSION.txt");
        return;
    }

    char buf[8192];
    DWORD rd = 0;
    ReadFile(h, buf, sizeof(buf) - 1, &rd, NULL);
    CloseHandle(h);
    buf[rd] = 0;

    wchar_t wbuf[8192];
    int wn = MultiByteToWideChar(CP_UTF8, 0, buf, (int)rd, wbuf, 8191);
    if (wn <= 0)
        wn = MultiByteToWideChar(CP_ACP, 0, buf, (int)rd, wbuf, 8191);
    if (wn <= 0) {
        StringCchCopyW(out, cap, L"VERSION.txt 读取失败");
        return;
    }
    wbuf[wn] = 0;

    wchar_t *p = wcsstr(wbuf, L"版本号");
    if (!p) {
        StringCchCopyW(out, cap, L"VERSION.txt 未写版本号");
        return;
    }
    p = wcschr(p, L'：');
    if (!p)
        p = wcschr(p, L':');
    if (!p) {
        StringCchCopyW(out, cap, L"VERSION.txt 未写版本号");
        return;
    }
    p++;
    while (*p == L' ' || *p == L'\t')
        p++;

    size_t i = 0;
    while (p[i] && p[i] != L'\r' && p[i] != L'\n' && i < cap - 1) {
        out[i] = p[i];
        i++;
    }
    while (i > 0 && (out[i - 1] == L' ' || out[i - 1] == L'\t'))
        i--;
    out[i] = 0;
}

int WINAPI WinMain(HINSTANCE hInst, HINSTANCE hPrev, LPSTR lpCmdLine, int nShow)
{
    (void)hInst;
    (void)hPrev;
    (void)lpCmdLine;
    (void)nShow;

    CoInitializeEx(NULL, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);

    wchar_t msg[8192];
    wchar_t checked[8192] = {0};
    wchar_t dir[MAX_PATH] = {0};

    if (!find_install(dir, MAX_PATH, checked, 8192)) {
        StringCchPrintfW(msg, 8192,
                         L"未找到看板安装目录，请先安装。\n\n"
                         L"已检查以下路径：\n%s",
                         checked[0] ? checked : L"  - （无法枚举桌面目录）");
        MessageBoxW(NULL, msg, L"创建看板图标", MB_ICONERROR | MB_OK);
        CoUninitialize();
        return 1;
    }

    wchar_t exe[MAX_PATH], icon[MAX_PATH], desktop[MAX_PATH], lnk[MAX_PATH];
    path_join(exe, MAX_PATH, dir, L"启动.exe");
    if (!file_exists(exe)) {
        StringCchPrintfW(msg, 8192,
                         L"目标程序不存在：\n%s\n\n安装目录：\n%s",
                         exe, dir);
        MessageBoxW(NULL, msg, L"创建看板图标", MB_ICONERROR | MB_OK);
        CoUninitialize();
        return 2;
    }

    path_join(icon, MAX_PATH, dir, L"public\\favicon.ico");
    if (!file_exists(icon))
        StringCchCopyW(icon, MAX_PATH, exe);

    if (!get_desktop(desktop, MAX_PATH)) {
        MessageBoxW(NULL,
                    L"无法定位桌面目录（SHGetFolderPathW 失败）。\n"
                    L"请确认当前用户已正常登录桌面。",
                    L"创建看板图标", MB_ICONERROR | MB_OK);
        CoUninitialize();
        return 3;
    }

    path_join(lnk, MAX_PATH, desktop, APP_NAME L".lnk");

    /* 先验证桌面可写，避免只报“未知错误” */
    wchar_t test[MAX_PATH];
    path_join(test, MAX_PATH, desktop, L".jzt_icon_write_test.tmp");
    HANDLE th = CreateFileW(test, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS,
                            FILE_ATTRIBUTE_TEMPORARY | FILE_FLAG_DELETE_ON_CLOSE, NULL);
    if (th == INVALID_HANDLE_VALUE) {
        DWORD e = GetLastError();
        wchar_t emsg[512];
        sys_error(e, emsg, 512);
        if (e == ERROR_ACCESS_DENIED)
            StringCchPrintfW(msg, 8192, L"无写桌面权限：\n%s\n\n%s", desktop, emsg);
        else
            StringCchPrintfW(msg, 8192, L"无法写入桌面：\n%s\n\n%s", desktop, emsg);
        MessageBoxW(NULL, msg, L"创建看板图标", MB_ICONERROR | MB_OK);
        CoUninitialize();
        return 4;
    }
    CloseHandle(th);

    wchar_t note[2048] = {0};
    rename_old_icons(desktop, lnk, note, 2048);

    HRESULT hr = create_link(lnk, exe, dir, icon, L"京东自动化看板（只读）");
    if (FAILED(hr)) {
        DWORD e = GetLastError();
        wchar_t emsg[512];
        sys_error(e, emsg, 512);
        if (e == ERROR_ACCESS_DENIED)
            StringCchPrintfW(msg, 8192, L"无写桌面权限，快捷方式创建失败：\n%s\n\n%s", lnk, emsg);
        else
            StringCchPrintfW(msg, 8192,
                             L"快捷方式创建失败：\n%s\n\nHRESULT 0x%08lX；%s",
                             lnk, (unsigned long)hr, emsg);
        MessageBoxW(NULL, msg, L"创建看板图标", MB_ICONERROR | MB_OK);
        CoUninitialize();
        return 5;
    }

    wchar_t version[128];
    read_version(dir, version, 128);

    StringCchPrintfW(msg, 8192,
                     L"图标已创建\n\n"
                     L"图标路径：\n%s\n\n"
                     L"指向程序：\n%s\n\n"
                     L"安装目录：\n%s\n\n"
                     L"版本号：%s%s%s",
                     lnk, exe, dir, version,
                     note[0] ? L"\n\n" : L"",
                     note[0] ? note : L"");
    MessageBoxW(NULL, msg, L"创建看板图标", MB_ICONINFORMATION | MB_OK);

    CoUninitialize();
    return 0;
}
