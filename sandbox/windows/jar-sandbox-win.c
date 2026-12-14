/*
 * J.A.R. Compute — Windows Native Unprivileged AppContainer + Job Object Launcher
 *
 * Runs the compute worker inside a Windows AppContainer with ZERO capabilities
 * (no internetClient -> zero network; no user profile / Documents / Desktop access;
 * isolated registry hive) and explicit ACLs granted ONLY on the single ephemeral
 * job directory + single worker script + read-only Node/Electron runtime directory.
 *
 * Works without Administrator privileges on Windows 10/11.
 *
 * Usage:
 *   jar-sandbox-win-x64.exe <job_dir> <job_out_dir> <worker_script> <cpu_percent> <node_bin> [args...]
 *
 * Build (MSVC):
 *   cl /O2 /W3 /Fe:sandbox\bin\jar-sandbox-win-x64.exe sandbox\windows\jar-sandbox-win.c userenv.lib advapi32.lib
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
  HRESULT hr = CreateAppContainerProfile(
      CONTAINER_NAME,
      L"J.A.R. Compute Isolated Worker",
      L"Zero-network compute-only sandbox for J.A.R. Medical scientific research",
      NULL, 0, &appContainerSid);
  if (hr == HRESULT_FROM_WIN32(ERROR_ALREADY_EXISTS)) {
    hr = DeriveAppContainerSidFromAppContainerName(CONTAINER_NAME, &appContainerSid);
  }
  if (FAILED(hr) || !appContainerSid) {
    fwprintf(stderr, L"CreateAppContainerProfile failed: 0x%08lx\n", (unsigned long)hr);
    return 70;
  }

  // Grant read-only on single worker script & jobDir, write ONLY on jobOutDir
  grant_sid_access(workerScript, appContainerSid, GENERIC_READ | GENERIC_EXECUTE, FALSE);
  grant_sid_access(jobDir, appContainerSid, GENERIC_READ | FILE_TRAVERSE | FILE_LIST_DIRECTORY, TRUE);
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

  // Build scrubbed Unicode environment block for the AppContainer child
  wchar_t sysRoot[MAX_PATH] = L"C:\\Windows";
  GetEnvironmentVariableW(L"SystemRoot", sysRoot, _countof(sysRoot));
  wchar_t nodeOpts[256] = L"--max-old-space-size=512";
  GetEnvironmentVariableW(L"NODE_OPTIONS", nodeOpts, _countof(nodeOpts));

  wchar_t envBlock[8192];
  ZeroMemory(envBlock, sizeof(envBlock));
  wchar_t *ep = envBlock;
  size_t rem = _countof(envBlock) - 2;
  int n;
  // Sorted alphabetically as required by CreateProcessW(CREATE_UNICODE_ENVIRONMENT)
  n = _snwprintf_s(ep, rem, _TRUNCATE, L"ELECTRON_RUN_AS_NODE=1"); ep += n + 1; rem -= n + 1;
  n = _snwprintf_s(ep, rem, _TRUNCATE, L"HOME=%s", jobDir); ep += n + 1; rem -= n + 1;
  n = _snwprintf_s(ep, rem, _TRUNCATE, L"NODE_OPTIONS=%s", nodeOpts); ep += n + 1; rem -= n + 1;
  n = _snwprintf_s(ep, rem, _TRUNCATE, L"PATH=%s\\System32", sysRoot); ep += n + 1; rem -= n + 1;
  n = _snwprintf_s(ep, rem, _TRUNCATE, L"SystemRoot=%s", sysRoot); ep += n + 1; rem -= n + 1;
  n = _snwprintf_s(ep, rem, _TRUNCATE, L"TEMP=%s", jobOutDir); ep += n + 1; rem -= n + 1;
  n = _snwprintf_s(ep, rem, _TRUNCATE, L"TMP=%s", jobOutDir); ep += n + 1; rem -= n + 1;
  n = _snwprintf_s(ep, rem, _TRUNCATE, L"WINDIR=%s", sysRoot); ep += n + 1; rem -= n + 1;
  *ep = L'\0';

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

  SIZE_T attrSize = 0;
  InitializeProcThreadAttributeList(NULL, 1, 0, &attrSize);
  LPPROC_THREAD_ATTRIBUTE_LIST attrList = (LPPROC_THREAD_ATTRIBUTE_LIST)HeapAlloc(GetProcessHeap(), 0, attrSize);
  if (!attrList || !InitializeProcThreadAttributeList(attrList, 1, 0, &attrSize)) {
    FreeSid(appContainerSid);
    return 71;
  }

  if (!UpdateProcThreadAttribute(
          attrList, 0, PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES,
          &caps, sizeof(caps), NULL, NULL)) {
    DeleteProcThreadAttributeList(attrList);
    HeapFree(GetProcessHeap(), 0, attrList);
    FreeSid(appContainerSid);
    return 72;
  }

  STARTUPINFOEXW si;
  ZeroMemory(&si, sizeof(si));
  si.StartupInfo.cb = sizeof(STARTUPINFOEXW);
  si.lpAttributeList = attrList;

  PROCESS_INFORMATION pi;
  ZeroMemory(&pi, sizeof(pi));

  BOOL ok = CreateProcessW(
      nodeBin,
      cmdLine,
      NULL, NULL,
      TRUE,
      EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT | CREATE_SUSPENDED | IDLE_PRIORITY_CLASS | CREATE_NO_WINDOW,
      envBlock,
      jobDir,
      &si.StartupInfo,
      &pi);

  DeleteProcThreadAttributeList(attrList);
  HeapFree(GetProcessHeap(), 0, attrList);

  if (!ok) {
    fwprintf(stderr, L"CreateProcessW(AppContainer) failed: %lu\n", GetLastError());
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
  return (int)exitCode;
}
