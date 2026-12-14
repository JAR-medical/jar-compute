/*
 * J.A.R. Compute — Windows Native Unprivileged AppContainer + Job Object Launcher
 *
 * Runs the compute worker inside a Windows AppContainer with ZERO capabilities
 * (no internetClient -> zero network; no user profile / Documents / Desktop access;
 * isolated registry hive) and explicit ACLs granted ONLY on the single ephemeral
 * job directory + read-only Node/Electron runtime directory.
 *
 * Redirects child stdout/stderr to temporary files inside job_out_dir (which has
 * explicit AppContainer write ACL) so AppContainer never fails inheriting parent
 * anonymous pipes, then relays them cleanly to parent stdout/stderr and deletes them.
 *
 * Works without Administrator privileges on Windows 10/11.
 *
 * Usage:
 *   jar-sandbox-win-x64.exe <job_dir> <job_out_dir> <worker_script> <cpu_percent> <node_bin> [args...]
 */
#define UNICODE
#define _UNICODE
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <aclapi.h>
#include <sddl.h>
#include <userenv.h>
#include <stdio.h>
#include <stdlib.h>

static const wchar_t *CONTAINER_NAME = L"JARMedical.ComputeWorker.v1";

static BOOL grant_sid_access(const wchar_t *path, PSID sid, DWORD accessMask, BOOL isDir) {
  EXPLICIT_ACCESSW ea;
  ZeroMemory(&ea, sizeof(ea));
  ea.grfAccessPermissions = accessMask;
  ea.grfAccessMode = GRANT_ACCESS;
  ea.grfInheritance = isDir ? SUB_CONTAINERS_AND_OBJECTS_INHERIT : NO_INHERITANCE;
  ea.Trustee.TrusteeForm = TRUSTEE_IS_SID;
  ea.Trustee.TrusteeType = TRUSTEE_IS_WELL_KNOWN_GROUP;
  ea.Trustee.ptstrName = (LPWSTR)sid;

  PACL oldDacl = NULL, newDacl = NULL;
  PSECURITY_DESCRIPTOR sd = NULL;
  DWORD rc = GetNamedSecurityInfoW(
      (LPWSTR)path, SE_FILE_OBJECT, DACL_SECURITY_INFORMATION,
      NULL, NULL, &oldDacl, NULL, &sd);
  if (rc != ERROR_SUCCESS) return FALSE;

  rc = SetEntriesInAclW(1, &ea, oldDacl, &newDacl);
  if (rc == ERROR_SUCCESS) {
    rc = SetNamedSecurityInfoW(
        (LPWSTR)path, SE_FILE_OBJECT, DACL_SECURITY_INFORMATION,
        NULL, NULL, newDacl, NULL);
    LocalFree(newDacl);
  }
  LocalFree(sd);
  return rc == ERROR_SUCCESS;
}

static void relay_and_delete(const wchar_t *filePath, FILE *dest) {
  HANDLE h = CreateFileW(filePath, GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE,
                         NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
  if (h != INVALID_HANDLE_VALUE) {
    char buf[4096];
    DWORD n = 0;
    while (ReadFile(h, buf, sizeof(buf), &n, NULL) && n > 0) {
      fwrite(buf, 1, n, dest);
    }
    fflush(dest);
    CloseHandle(h);
  }
  DeleteFileW(filePath);
}

int wmain(int argc, wchar_t **argv) {
  if (argc < 6) {
    fwprintf(stderr, L"Usage: %s <job_dir> <job_out_dir> <worker_script> <cpu_percent> <node_bin> [args...]\n", argv[0]);
    return 64;
  }

  const wchar_t *jobDir = argv[1];
  const wchar_t *jobOutDir = argv[2];
  const wchar_t *workerScript = argv[3];
  int cpuPercent = _wtoi(argv[4]);
  const wchar_t *nodeBin = argv[5];

  if (cpuPercent < 10) cpuPercent = 10;
  if (cpuPercent > 100) cpuPercent = 100;

  PSID appContainerSid = NULL;
  HRESULT hr = E_FAIL;
  // Retry briefly if multiple workers initialize the shared AppContainer profile concurrently
  for (int attempt = 0; attempt < 8; attempt++) {
    hr = CreateAppContainerProfile(
        CONTAINER_NAME,
        L"J.A.R. Compute Isolated Worker",
        L"Zero-network compute-only sandbox for J.A.R. Medical scientific research",
        NULL, 0, &appContainerSid);
    if (SUCCEEDED(hr) && appContainerSid) break;
    if (hr == HRESULT_FROM_WIN32(ERROR_ALREADY_EXISTS)) {
      hr = DeriveAppContainerSidFromAppContainerName(CONTAINER_NAME, &appContainerSid);
      if (SUCCEEDED(hr) && appContainerSid) break;
    }
    Sleep(80);
  }
  if (FAILED(hr) || !appContainerSid) {
    fwprintf(stderr, L"CreateAppContainerProfile failed: 0x%08lx\n", (unsigned long)hr);
    return 70;
  }

  // Grant read-only on jobDir + workerScript, read/write ONLY on jobOutDir
  grant_sid_access(jobDir, appContainerSid, GENERIC_READ | FILE_TRAVERSE | FILE_LIST_DIRECTORY, TRUE);
  grant_sid_access(workerScript, appContainerSid, GENERIC_READ | GENERIC_EXECUTE, FALSE);
  grant_sid_access(jobOutDir, appContainerSid, GENERIC_READ | GENERIC_WRITE | DELETE | FILE_TRAVERSE | FILE_LIST_DIRECTORY, TRUE);

  // Grant read/exec on node/Electron binary's parent directory
  wchar_t nodeDir[MAX_PATH * 2];
  wcsncpy_s(nodeDir, _countof(nodeDir), nodeBin, _TRUNCATE);
  wchar_t *sep = wcsrchr(nodeDir, L'\\');
  if (!sep) sep = wcsrchr(nodeDir, L'/');
  if (sep) {
    *sep = L'\0';
    grant_sid_access(nodeDir, appContainerSid, GENERIC_READ | GENERIC_EXECUTE, TRUE);
  }

  // Create AppContainer-accessible inheritable stdout/stderr log files inside jobOutDir
  wchar_t outLogPath[MAX_PATH * 2];
  wchar_t errLogPath[MAX_PATH * 2];
  _snwprintf_s(outLogPath, _countof(outLogPath), _TRUNCATE, L"%s\\.worker.out", jobOutDir);
  _snwprintf_s(errLogPath, _countof(errLogPath), _TRUNCATE, L"%s\\.worker.err", jobOutDir);

  SECURITY_ATTRIBUTES sa;
  ZeroMemory(&sa, sizeof(sa));
  sa.nLength = sizeof(sa);
  sa.bInheritHandle = TRUE;

  HANDLE hNull = CreateFileW(L"NUL", GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, &sa, OPEN_EXISTING, 0, NULL);
  HANDLE hOut = CreateFileW(outLogPath, GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, &sa, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
  HANDLE hErr = CreateFileW(errLogPath, GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, &sa, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);

  if (hOut == INVALID_HANDLE_VALUE || hErr == INVALID_HANDLE_VALUE) {
    fwprintf(stderr, L"Failed to create worker stdio files: %lu\n", GetLastError());
    if (hNull != INVALID_HANDLE_VALUE) CloseHandle(hNull);
    if (hOut != INVALID_HANDLE_VALUE) CloseHandle(hOut);
    if (hErr != INVALID_HANDLE_VALUE) CloseHandle(hErr);
    FreeSid(appContainerSid);
    return 74;
  }

  // Build quoted command line for CreateProcessW
  wchar_t cmdLine[8192];
  cmdLine[0] = L'\0';
  for (int i = 5; i < argc; i++) {
    if (i > 5) wcscat_s(cmdLine, _countof(cmdLine), L" ");
    wcscat_s(cmdLine, _countof(cmdLine), L"\"");
    wcscat_s(cmdLine, _countof(cmdLine), argv[i]);
    wcscat_s(cmdLine, _countof(cmdLine), L"\"");
  }

  SECURITY_CAPABILITIES caps;
  ZeroMemory(&caps, sizeof(caps));
  caps.AppContainerSid = appContainerSid;
  caps.Capabilities = NULL;
  caps.CapabilityCount = 0; // ZERO network, ZERO profile/Documents access!

  HANDLE inheritHandles[3] = { hNull, hOut, hErr };
  DWORD handleCount = (hNull != INVALID_HANDLE_VALUE) ? 3 : 2;
  HANDLE *handlePtr = (hNull != INVALID_HANDLE_VALUE) ? inheritHandles : &inheritHandles[1];

  SIZE_T attrSize = 0;
  InitializeProcThreadAttributeList(NULL, 2, 0, &attrSize);
  LPPROC_THREAD_ATTRIBUTE_LIST attrList = (LPPROC_THREAD_ATTRIBUTE_LIST)HeapAlloc(GetProcessHeap(), 0, attrSize);
  if (!attrList || !InitializeProcThreadAttributeList(attrList, 2, 0, &attrSize)) {
    CloseHandle(hOut); CloseHandle(hErr);
    if (hNull != INVALID_HANDLE_VALUE) CloseHandle(hNull);
    FreeSid(appContainerSid);
    return 71;
  }

  if (!UpdateProcThreadAttribute(
          attrList, 0, PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES,
          &caps, sizeof(caps), NULL, NULL) ||
      !UpdateProcThreadAttribute(
          attrList, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
          handlePtr, handleCount * sizeof(HANDLE), NULL, NULL)) {
    DeleteProcThreadAttributeList(attrList);
    HeapFree(GetProcessHeap(), 0, attrList);
    CloseHandle(hOut); CloseHandle(hErr);
    if (hNull != INVALID_HANDLE_VALUE) CloseHandle(hNull);
    FreeSid(appContainerSid);
    return 72;
  }

  STARTUPINFOEXW si;
  ZeroMemory(&si, sizeof(si));
  si.StartupInfo.cb = sizeof(STARTUPINFOEXW);
  si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
  si.StartupInfo.hStdInput = (hNull != INVALID_HANDLE_VALUE) ? hNull : NULL;
  si.StartupInfo.hStdOutput = hOut;
  si.StartupInfo.hStdError = hErr;
  si.lpAttributeList = attrList;

  PROCESS_INFORMATION pi;
  ZeroMemory(&pi, sizeof(pi));

  BOOL ok = CreateProcessW(
      nodeBin,
      cmdLine,
      NULL, NULL,
      TRUE,
      EXTENDED_STARTUPINFO_PRESENT | CREATE_SUSPENDED | IDLE_PRIORITY_CLASS | CREATE_NO_WINDOW,
      NULL,
      jobDir,
      &si.StartupInfo,
      &pi);
  DWORD createErr = ok ? 0 : GetLastError();

  DeleteProcThreadAttributeList(attrList);
  HeapFree(GetProcessHeap(), 0, attrList);
  CloseHandle(hOut);
  CloseHandle(hErr);
  if (hNull != INVALID_HANDLE_VALUE) CloseHandle(hNull);

  if (!ok) {
    fwprintf(stderr, L"CreateProcessW(AppContainer) failed: %lu\n", createErr);
    DeleteFileW(outLogPath);
    DeleteFileW(errLogPath);
    FreeSid(appContainerSid);
    return 73;
  }

  HANDLE job = CreateJobObjectW(NULL, NULL);
  if (job) {
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION ext;
    ZeroMemory(&ext, sizeof(ext));
    ext.BasicLimitInformation.LimitFlags =
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION;
    SetInformationJobObject(job, JobObjectExtendedLimitInformation, &ext, sizeof(ext));

    JOBOBJECT_CPU_RATE_CONTROL_INFORMATION cpu;
    ZeroMemory(&cpu, sizeof(cpu));
    cpu.ControlFlags = JOB_OBJECT_CPU_RATE_CONTROL_ENABLE | JOB_OBJECT_CPU_RATE_CONTROL_HARD_CAP;
    cpu.CpuRate = (DWORD)(cpuPercent * 100);
    SetInformationJobObject(job, JobObjectCpuRateControlInformation, &cpu, sizeof(cpu));

    AssignProcessToJobObject(job, pi.hProcess);
  }

  ResumeThread(pi.hThread);
  WaitForSingleObject(pi.hProcess, INFINITE);

  DWORD exitCode = 1;
  GetExitCodeProcess(pi.hProcess, &exitCode);

  CloseHandle(pi.hThread);
  CloseHandle(pi.hProcess);
  if (job) CloseHandle(job);
  FreeSid(appContainerSid);

  relay_and_delete(outLogPath, stdout);
  relay_and_delete(errLogPath, stderr);
  return (int)exitCode;
}
