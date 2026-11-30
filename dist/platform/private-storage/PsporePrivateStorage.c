/* Win32 verifier for pSpore's private storage. */
#define WIN32_LEAN_AND_MEAN
#ifndef _WIN32_WINNT
#define _WIN32_WINNT 0x0A00
#endif
#include <windows.h>
#include <aclapi.h>
#include <sddl.h>
#include <winioctl.h>

#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
#include <wchar.h>

#define ARRAY_SIZE(a) (sizeof(a) / sizeof((a)[0]))

static const DWORD ancestor_mutation = GENERIC_ALL | GENERIC_WRITE | FILE_WRITE_DATA | FILE_WRITE_EA |
    FILE_DELETE_CHILD | FILE_WRITE_ATTRIBUTES | DELETE | WRITE_DAC | WRITE_OWNER;

typedef enum { EXPECT_FILE, EXPECT_DIRECTORY, EXPECT_ANY } PathType;

typedef struct {
    wchar_t *path;
    PathType type;
    BOOL private_path;
} CheckedPath;

typedef struct {
    TOKEN_USER *token_user;
    PSID system;
    PSID administrators;
    PSID creator_owner;
    PSID trusted_installer;
    wchar_t verified_drive;
    CheckedPath *checked;
    size_t checked_count;
    size_t checked_capacity;
} Verification;

static void write_error_utf8(const char *message, size_t length)
{
    static const char alphabet[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    fputs("PSPORE_STORAGE_ERROR:", stderr);
    for (size_t i = 0; i < length; i += 3) {
        unsigned a = (unsigned char)message[i];
        unsigned b = i + 1 < length ? (unsigned char)message[i + 1] : 0;
        unsigned c = i + 2 < length ? (unsigned char)message[i + 2] : 0;
        fputc(alphabet[a >> 2], stderr);
        fputc(alphabet[((a & 3) << 4) | (b >> 4)], stderr);
        fputc(i + 1 < length ? alphabet[((b & 15) << 2) | (c >> 6)] : '=', stderr);
        fputc(i + 2 < length ? alphabet[c & 63] : '=', stderr);
    }
    fputc('\n', stderr);
}

static _Noreturn void fail(const wchar_t *reason, const wchar_t *path, DWORD error)
{
    const wchar_t *context = path == NULL ? L"" : path;
    size_t capacity = wcslen(reason) + wcslen(context) + 48;
    wchar_t *description = calloc(capacity, sizeof(*description));
    if (description != NULL) {
        int formatted = error == ERROR_SUCCESS
            ? swprintf(description, capacity, L"%ls%ls%ls", reason, *context ? L": " : L"", context)
            : swprintf(description, capacity, L"%ls%ls%ls (Win32 %lu)", reason, *context ? L": " : L"", context, error);
        int bytes = formatted >= 0
            ? WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, description, -1, NULL, 0, NULL, NULL)
            : 0;
        if (bytes > 0) {
            char *utf8 = malloc((size_t)bytes);
            if (utf8 != NULL && WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, description, -1, utf8, bytes, NULL, NULL)) {
                write_error_utf8(utf8, (size_t)bytes - 1);
                exit(1);
            }
        }
    }
    static const char generic[] = "Native Windows storage helper could not report its diagnostic";
    write_error_utf8(generic, sizeof(generic) - 1);
    exit(1);
}

static void *allocate(size_t bytes)
{
    void *result = malloc(bytes);
    if (result == NULL) fail(L"Out of memory", NULL, ERROR_SUCCESS);
    return result;
}

static wchar_t *read_environment(const wchar_t *name)
{
    DWORD capacity = GetEnvironmentVariableW(name, NULL, 0);
    if (capacity == 0) fail(L"Missing private storage operation input", name, GetLastError());
    wchar_t *value = allocate((size_t)capacity * sizeof(*value));
    DWORD length = GetEnvironmentVariableW(name, value, capacity);
    if (length == 0 || length >= capacity) fail(L"Cannot read private storage operation input", name, GetLastError());
    return value;
}

static TOKEN_USER *current_user(void)
{
    HANDLE token;
    if (!OpenThreadToken(GetCurrentThread(), TOKEN_QUERY, TRUE, &token)) {
        DWORD error = GetLastError();
        if (error != ERROR_NO_TOKEN) fail(L"Cannot obtain the current thread token", NULL, error);
        if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token))
            fail(L"Cannot obtain the current process token", NULL, GetLastError());
    }
    DWORD bytes = 0;
    BOOL queried = GetTokenInformation(token, TokenUser, NULL, 0, &bytes);
    if (queried || GetLastError() != ERROR_INSUFFICIENT_BUFFER || bytes < sizeof(TOKEN_USER))
        fail(L"Cannot obtain current user SID size", NULL, GetLastError());
    TOKEN_USER *user = allocate(bytes);
    if (!GetTokenInformation(token, TokenUser, user, bytes, &bytes) ||
        user->User.Sid == NULL || !IsValidSid(user->User.Sid))
        fail(L"Cannot obtain the current user SID", NULL, GetLastError());
    CloseHandle(token);
    return user;
}

static PSID sid_from_string(const wchar_t *value)
{
    PSID sid;
    if (!ConvertStringSidToSidW(value, &sid))
        fail(L"Cannot construct a trusted Windows SID", NULL, GetLastError());
    return sid;
}

static Verification verification(void)
{
    Verification result = {
        .token_user = current_user(),
        .system = sid_from_string(L"S-1-5-18"),
        .administrators = sid_from_string(L"S-1-5-32-544"),
        .creator_owner = sid_from_string(L"S-1-3-0"),
        .trusted_installer = sid_from_string(L"S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464"),
    };
    return result;
}

static BOOL trusted_sid(const Verification *state, PSID sid, BOOL private_path)
{
    return EqualSid(sid, state->token_user->User.Sid) || EqualSid(sid, state->system) ||
        EqualSid(sid, state->administrators) || (!private_path && EqualSid(sid, state->trusted_installer));
}

static void assert_acl(const Verification *state, HANDLE handle, const wchar_t *path, BOOL directory, BOOL private_path)
{
    PSID owner = NULL;
    PACL dacl = NULL;
    PSECURITY_DESCRIPTOR descriptor = NULL;
    DWORD error = GetSecurityInfo(handle, SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
        &owner, NULL, &dacl, NULL, &descriptor);
    if (error != ERROR_SUCCESS) fail(L"Cannot read owner and DACL", path, error);
    if (owner == NULL || !IsValidSid(owner) || !trusted_sid(state, owner, private_path) || dacl == NULL)
        fail(L"Untrusted owner or missing DACL on", path, ERROR_SUCCESS);
    if (!IsValidAcl(dacl)) fail(L"Invalid DACL on", path, ERROR_SUCCESS);
    for (DWORD i = 0; i < dacl->AceCount; i++) {
        LPVOID raw = NULL;
        if (!GetAce(dacl, i, &raw)) fail(L"Cannot read DACL entry", path, GetLastError());
        const ACE_HEADER *header = raw;
        if (header->AceType == ACCESS_DENIED_ACE_TYPE) continue;
        const ACCESS_ALLOWED_ACE *ace = raw;
        const size_t sid_offset = offsetof(ACCESS_ALLOWED_ACE, SidStart);
        if (header->AceType != ACCESS_ALLOWED_ACE_TYPE || header->AceSize < sid_offset + offsetof(SID, SubAuthority))
            fail(L"Unsupported DACL entry on", path, ERROR_SUCCESS);
        PSID sid = (BYTE *)raw + sid_offset;
        if (!IsValidSid(sid) || GetLengthSid(sid) > header->AceSize - sid_offset)
            fail(L"Invalid SID in DACL entry on", path, ERROR_SUCCESS);
        BOOL inherit_only = (header->AceFlags & INHERIT_ONLY_ACE) != 0;
        // .NET Framework CommonAcl.InspectAce discards inherit-only ACEs that
        // cannot apply to this object or its children. Apply that rule only to
        // validated basic allow entries. Directory entries that can reach a
        // child must still pass the private/ancestor policy below.
        if (inherit_only && (!directory || !(header->AceFlags & (OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE)))) continue;
        if (trusted_sid(state, sid, private_path) || (inherit_only && EqualSid(sid, state->creator_owner))) continue;
        if ((private_path && ace->Mask != 0) ||
            (!private_path && !inherit_only && (ace->Mask & ancestor_mutation) != 0))
            fail(L"DACL permits access by another Windows account on", path, ERROR_SUCCESS);
    }
    LocalFree(descriptor);
}

static void create_private_directory(const Verification *state, const wchar_t *path)
{
    DWORD acl_storage[(sizeof(ACL) + 3 * (offsetof(ACCESS_ALLOWED_ACE, SidStart) + SECURITY_MAX_SID_SIZE) + 3) / 4];
    PACL dacl = (PACL)acl_storage;
    PSID allowed[] = { state->token_user->User.Sid, state->system, state->administrators };
    if (!InitializeAcl(dacl, sizeof(acl_storage), ACL_REVISION))
        fail(L"Cannot construct private directory DACL", path, GetLastError());
    for (size_t i = 0; i < ARRAY_SIZE(allowed); i++) {
        BOOL duplicate = FALSE;
        for (size_t j = 0; j < i; j++) if (EqualSid(allowed[i], allowed[j])) duplicate = TRUE;
        if (!duplicate && !AddAccessAllowedAceEx(dacl, ACL_REVISION, CONTAINER_INHERIT_ACE | OBJECT_INHERIT_ACE,
            FILE_ALL_ACCESS, allowed[i]))
            fail(L"Cannot construct a private directory access rule", path, GetLastError());
    }
    SECURITY_DESCRIPTOR descriptor;
    if (!InitializeSecurityDescriptor(&descriptor, SECURITY_DESCRIPTOR_REVISION) ||
        !SetSecurityDescriptorOwner(&descriptor, state->token_user->User.Sid, FALSE) ||
        !SetSecurityDescriptorDacl(&descriptor, TRUE, dacl, FALSE) ||
        !SetSecurityDescriptorControl(&descriptor, SE_DACL_PROTECTED, SE_DACL_PROTECTED))
        fail(L"Cannot construct the protected directory descriptor", path, GetLastError());
    SECURITY_ATTRIBUTES attributes = { sizeof(attributes), &descriptor, FALSE };
    if (!CreateDirectoryW(path, &attributes)) {
        DWORD error = GetLastError();
        // A competing creator may have made the directory; its ACL must still pass every check below.
        if (error != ERROR_ALREADY_EXISTS) fail(L"Cannot create a protected directory", path, error);
    }
}

static BOOL missing_path(DWORD error)
{
    return error == ERROR_FILE_NOT_FOUND || error == ERROR_PATH_NOT_FOUND;
}

static HANDLE open_for_verification(const wchar_t *path)
{
    return CreateFileW(path, READ_CONTROL, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
        NULL, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, NULL);
}

static BOOL is_reparse_point(HANDLE handle, const wchar_t *path)
{
    BYTE data[MAXIMUM_REPARSE_DATA_BUFFER_SIZE];
    DWORD size = 0;
    if (DeviceIoControl(handle, FSCTL_GET_REPARSE_POINT, NULL, 0, data, sizeof(data), &size, NULL)) return TRUE;
    DWORD error = GetLastError();
    if (error != ERROR_NOT_A_REPARSE_POINT) fail(L"Cannot determine whether path is a reparse point", path, error);
    return FALSE;
}

static BOOL verify_item(const Verification *state, const wchar_t *path, PathType expected, BOOL private_path, BOOL create,
    BOOL *is_directory)
{
    HANDLE handle = open_for_verification(path);
    if (handle == INVALID_HANDLE_VALUE) {
        DWORD error = GetLastError();
        if (!missing_path(error)) fail(L"Cannot open path metadata", path, error);
        if (!create) return FALSE;
        create_private_directory(state, path);
        handle = open_for_verification(path);
        if (handle == INVALID_HANDLE_VALUE) fail(L"Cannot open the newly created directory", path, GetLastError());
    }
    // Query the type, reparse state and DACL from the same object. FileStandardInfo
    // and FSCTL_GET_REPARSE_POINT do not require FILE_READ_ATTRIBUTES.
    if (is_reparse_point(handle, path))
        fail(L"Unexpected file type or reparse point", path, ERROR_SUCCESS);
    FILE_STANDARD_INFO info;
    if (!GetFileInformationByHandleEx(handle, FileStandardInfo, &info, sizeof(info)))
        fail(L"Cannot read path type", path, GetLastError());
    BOOL directory = info.Directory != 0;
    if (expected != EXPECT_ANY && directory != (expected == EXPECT_DIRECTORY))
        fail(L"Unexpected file type or reparse point", path, ERROR_SUCCESS);
    assert_acl(state, handle, path, directory, private_path);
    CloseHandle(handle);
    if (is_directory != NULL) *is_directory = directory;
    return TRUE;
}

static BOOL checked_path(const Verification *state, const wchar_t *path, PathType type, BOOL private_path)
{
    for (size_t i = 0; i < state->checked_count; i++) {
        const CheckedPath *entry = &state->checked[i];
        if (entry->type == type && (!private_path || entry->private_path) && wcscmp(entry->path, path) == 0) return TRUE;
    }
    return FALSE;
}

static void remember_path(Verification *state, const wchar_t *path, PathType type, BOOL private_path)
{
    if (state->checked_count == state->checked_capacity) {
        size_t capacity = state->checked_capacity == 0 ? 16 : state->checked_capacity * 2;
        CheckedPath *checked = realloc(state->checked, capacity * sizeof(*checked));
        if (checked == NULL) fail(L"Out of memory", NULL, ERROR_SUCCESS);
        state->checked = checked;
        state->checked_capacity = capacity;
    }
    wchar_t *copy = allocate((wcslen(path) + 1) * sizeof(*copy));
    wcscpy(copy, path);
    state->checked[state->checked_count++] = (CheckedPath){ copy, type, private_path };
}

static void validate_drive_path(const wchar_t *path)
{
    if (wcslen(path) < 3 || !((path[0] >= L'A' && path[0] <= L'Z') || (path[0] >= L'a' && path[0] <= L'z')) ||
        path[1] != L':' || path[2] != L'\\' || wcschr(path + 2, L':') != NULL)
        fail(L"Local drive path required", path, ERROR_SUCCESS);
}

static BOOL equal_word(const wchar_t *part, size_t length, const wchar_t *word)
{
    return length == wcslen(word) && CompareStringOrdinal(part, (int)length, word, (int)length, TRUE) == CSTR_EQUAL;
}

static void validate_component(const wchar_t *part, size_t length, const wchar_t *path)
{
    for (size_t i = 0; i < length; i++) {
        if (part[i] < 32 || wcschr(L"<>:\"/\\|?*", part[i]) != NULL)
            fail(L"Unsupported Windows path component", path, ERROR_SUCCESS);
    }
    if (part[length - 1] == L'.' || part[length - 1] == L' ')
        fail(L"Unsupported Windows path component", path, ERROR_SUCCESS);
    const wchar_t *period = wmemchr(part, L'.', length);
    size_t stem = period == NULL ? length : (size_t)(period - part);
    static const wchar_t *const reserved[] = { L"CON", L"CONIN$", L"CONOUT$", L"PRN", L"AUX", L"NUL" };
    for (size_t index = 0; index < ARRAY_SIZE(reserved); index++) {
        if (equal_word(part, stem, reserved[index])) fail(L"Unsupported Windows path component", path, ERROR_SUCCESS);
    }
    if (stem == 4 && (equal_word(part, 3, L"COM") || equal_word(part, 3, L"LPT")) &&
        wcschr(L"123456789\u00b9\u00b2\u00b3", part[3]) != NULL)
        fail(L"Unsupported Windows path component", path, ERROR_SUCCESS);
}

static void validate_volume(Verification *state, const wchar_t *path)
{
    wchar_t drive = path[0] >= L'a' ? path[0] - (L'a' - L'A') : path[0];
    if (drive == state->verified_drive) return;
    wchar_t root[] = { drive, L':', L'\\', L'\0' };
    if (GetDriveTypeW(root) != DRIVE_FIXED)
        fail(L"A local fixed NTFS drive is required", path, ERROR_SUCCESS);
    wchar_t filesystem[32];
    if (!GetVolumeInformationW(root, NULL, 0, NULL, NULL, NULL, filesystem, ARRAY_SIZE(filesystem)))
        fail(L"Cannot determine the drive filesystem", path, GetLastError());
    if (!equal_word(filesystem, wcslen(filesystem), L"NTFS"))
        fail(L"A local fixed NTFS drive is required", path, ERROR_SUCCESS);
    state->verified_drive = drive;
}

static BOOL assert_path(Verification *state, const wchar_t *path, PathType type, BOOL create)
{
    validate_drive_path(path);
    validate_volume(state, path);
    const wchar_t *next = path + 3;
    while (*next == L'\\') next++;
    if (*next == L'\0') fail(L"The drive root cannot be a pSpore path", path, ERROR_SUCCESS);
    wchar_t *candidate = allocate((wcslen(path) + 1) * sizeof(*candidate));
    wmemcpy(candidate, path, 3);
    candidate[3] = L'\0';
    size_t length = 3;
    BOOL last = FALSE;
    for (;;) {
        PathType expected = last ? type : EXPECT_DIRECTORY;
        if (!checked_path(state, candidate, expected, last)) {
            if (!verify_item(state, candidate, expected, last, create, NULL)) {
                free(candidate);
                return FALSE;
            }
            remember_path(state, candidate, expected, last);
        }
        if (last) break;
        const wchar_t *component = next;
        while (*next != L'\\' && *next != L'\0') next++;
        size_t component_length = (size_t)(next - component);
        validate_component(component, component_length, path);
        if (length > 3) candidate[length++] = L'\\';
        wmemcpy(candidate + length, component, component_length);
        length += component_length;
        candidate[length] = L'\0';
        while (*next == L'\\') next++;
        last = *next == L'\0';
    }
    free(candidate);
    return TRUE;
}

static wchar_t *join_path(const wchar_t *directory, const wchar_t *name)
{
    size_t length = wcslen(directory);
    wchar_t *result = allocate((length + wcslen(name) + 2) * sizeof(*result));
    wcscpy(result, directory);
    if (length > 0 && directory[length - 1] != L'\\') result[length++] = L'\\';
    wcscpy(result + length, name);
    return result;
}

static void assert_credential_tree(const Verification *state, const wchar_t *directory)
{
    wchar_t *pattern = join_path(directory, L"*");
    WIN32_FIND_DATAW entry;
    HANDLE items = FindFirstFileW(pattern, &entry);
    if (items == INVALID_HANDLE_VALUE) {
        DWORD error = GetLastError();
        if (error != ERROR_FILE_NOT_FOUND) fail(L"Cannot enumerate private directory", directory, error);
        free(pattern);
        return;
    }
    free(pattern);
    do {
        const wchar_t *name = entry.cFileName;
        if (wcscmp(name, L".") == 0 || wcscmp(name, L"..") == 0) continue;
        validate_component(name, wcslen(name), directory);
        wchar_t *path = join_path(directory, name);
        BOOL is_directory = FALSE;
        if (verify_item(state, path, EXPECT_ANY, TRUE, FALSE, &is_directory) && is_directory)
            assert_credential_tree(state, path);
        free(path);
    } while (FindNextFileW(items, &entry));
    DWORD error = GetLastError();
    FindClose(items);
    if (error != ERROR_NO_MORE_FILES) fail(L"Cannot enumerate private directory", directory, error);
}

static void prepare_home(Verification *state, const wchar_t *target)
{
    static const wchar_t *const directories[] = { L"run", L"credentials", L"state", L"state\\pi", L"plugins" };
    static const wchar_t *const files[] = {
        L"config.json", L"run\\daemon.lock", L"run\\endpoint.json", L"run\\daemon.transport.json",
        L"run\\daemon.log", L"run\\on-demand.service", L"run\\logon-task", L"state\\resource-trust.json",
        L"state\\pi\\auth.json", L"state\\pi\\models.json",
    };
    assert_path(state, target, EXPECT_DIRECTORY, TRUE);
    for (size_t i = 0; i < ARRAY_SIZE(directories); i++) {
        wchar_t *path = join_path(target, directories[i]);
        assert_path(state, path, EXPECT_DIRECTORY, FALSE);
        free(path);
    }
    for (size_t i = 0; i < ARRAY_SIZE(files); i++) {
        wchar_t *path = join_path(target, files[i]);
        assert_path(state, path, EXPECT_FILE, FALSE);
        free(path);
    }
    wchar_t *credentials = join_path(target, L"credentials");
    if (assert_path(state, credentials, EXPECT_DIRECTORY, FALSE)) assert_credential_tree(state, credentials);
    free(credentials);
}

static void require_directory(Verification *state, const wchar_t *path)
{
    if (!assert_path(state, path, EXPECT_DIRECTORY, FALSE))
        fail(L"Directory does not exist", path, ERROR_SUCCESS);
}

int main(void)
{
    wchar_t *action = read_environment(L"PSPORE_PRIVATE_STORAGE_ACTION");
    wchar_t *target = read_environment(L"PSPORE_PRIVATE_STORAGE_PATH");
    Verification state = verification();
    int result = 0;
    if (wcscmp(action, L"prepare") == 0) {
        prepare_home(&state, target);
    } else if (wcscmp(action, L"directory") == 0) {
        require_directory(&state, target);
    } else if (wcscmp(action, L"file") == 0) {
        result = assert_path(&state, target, EXPECT_FILE, FALSE) ? 0 : 3;
    } else if (wcscmp(action, L"file-destination") == 0) {
        validate_drive_path(target);
        size_t length = (size_t)(wcsrchr(target, L'\\') - target);
        if (length == 2) length = 3;
        wchar_t *parent = allocate((length + 1) * sizeof(*parent));
        wmemcpy(parent, target, length);
        parent[length] = L'\0';
        require_directory(&state, parent);
        free(parent);
        assert_path(&state, target, EXPECT_FILE, FALSE);
    } else {
        fail(L"Unsupported pSpore private storage operation", NULL, ERROR_SUCCESS);
    }
    for (size_t i = 0; i < state.checked_count; i++) free(state.checked[i].path);
    free(state.checked);
    free(state.token_user);
    LocalFree(state.system);
    LocalFree(state.administrators);
    LocalFree(state.creator_owner);
    LocalFree(state.trusted_installer);
    free(action);
    free(target);
    return result;
}
