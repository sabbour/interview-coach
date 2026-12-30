$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class InterviewCoachCredentialStore
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct CREDENTIAL
    {
        public int Flags;
        public int Type;
        public IntPtr TargetName;
        public IntPtr Comment;
        public long LastWritten;
        public int CredentialBlobSize;
        public IntPtr CredentialBlob;
        public int Persist;
        public int AttributeCount;
        public IntPtr Attributes;
        public IntPtr TargetAlias;
        public IntPtr UserName;
    }

    [DllImport("Advapi32.dll", EntryPoint = "CredWriteW", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CredWrite(ref CREDENTIAL credential, uint flags);

    [DllImport("Advapi32.dll", EntryPoint = "CredReadW", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CredRead(string target, int type, int flags, out IntPtr credential);

    [DllImport("Advapi32.dll", EntryPoint = "CredDeleteW", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CredDelete(string target, int type, int flags);

    [DllImport("Advapi32.dll", EntryPoint = "CredFree", SetLastError = false)]
    private static extern void CredFree(IntPtr credential);

    public static int Write(string target, byte[] secret)
    {
        IntPtr targetPointer = IntPtr.Zero;
        IntPtr userPointer = IntPtr.Zero;
        IntPtr blobPointer = IntPtr.Zero;
        try
        {
            targetPointer = Marshal.StringToHGlobalUni(target);
            userPointer = Marshal.StringToHGlobalUni("Interview Coach");
            blobPointer = Marshal.AllocHGlobal(secret.Length);
            Marshal.Copy(secret, 0, blobPointer, secret.Length);
            var credential = new CREDENTIAL
            {
                Type = 1,
                TargetName = targetPointer,
                CredentialBlobSize = secret.Length,
                CredentialBlob = blobPointer,
                Persist = 2,
                UserName = userPointer
            };
            if (CredWrite(ref credential, 0)) return 0;
            return Marshal.GetLastWin32Error();
        }
        finally
        {
            if (blobPointer != IntPtr.Zero)
            {
                for (int index = 0; index < secret.Length; index++) Marshal.WriteByte(blobPointer, index, 0);
                Marshal.FreeHGlobal(blobPointer);
            }
            if (targetPointer != IntPtr.Zero) Marshal.FreeHGlobal(targetPointer);
            if (userPointer != IntPtr.Zero) Marshal.FreeHGlobal(userPointer);
            Array.Clear(secret, 0, secret.Length);
        }
    }

    public static int Read(string target, out byte[] secret)
    {
        secret = Array.Empty<byte>();
        IntPtr pointer;
        if (!CredRead(target, 1, 0, out pointer)) return Marshal.GetLastWin32Error();
        try
        {
            var credential = (CREDENTIAL)Marshal.PtrToStructure(pointer, typeof(CREDENTIAL));
            if (credential.CredentialBlobSize < 0 || credential.CredentialBlobSize > 4096) return 87;
            secret = new byte[credential.CredentialBlobSize];
            if (secret.Length > 0) Marshal.Copy(credential.CredentialBlob, secret, 0, secret.Length);
            return 0;
        }
        finally
        {
            CredFree(pointer);
        }
    }

    public static int Delete(string target)
    {
        if (CredDelete(target, 1, 0)) return 0;
        return Marshal.GetLastWin32Error();
    }
}
'@

$target = $args[1]
$operation = $args[0]
if ($target -notmatch '^InterviewCoach/v1/(foundry|decision|speech|custom-inference|custom-decision|custom-inference-headers|custom-decision-headers)/[a-f0-9]{64}$') {
    [Console]::Out.WriteLine('{"ok":false,"error":"store_unavailable"}')
    exit 0
}

try {
    $payload = [Console]::In.ReadToEnd() | ConvertFrom-Json
    switch ($operation) {
        'write' {
            if (-not ($payload.secret -is [string]) -or [string]::IsNullOrWhiteSpace($payload.secret)) {
                [Console]::Out.WriteLine('{"ok":false,"error":"store_unavailable"}')
                exit 0
            }
            $secretBytes = [System.Text.Encoding]::UTF8.GetBytes($payload.secret)
            if ($secretBytes.Length -gt 4096) {
                [Array]::Clear($secretBytes, 0, $secretBytes.Length)
                [Console]::Out.WriteLine('{"ok":false,"error":"store_unavailable"}')
                exit 0
            }
            $code = [InterviewCoachCredentialStore]::Write($target, $secretBytes)
            if ($code -eq 0) {
                [Console]::Out.WriteLine('{"ok":true}')
            } else {
                $storeError = if ($code -eq 5) { 'access_denied' } else { 'store_unavailable' }
                $reply = @{ ok = $false; error = $storeError } | ConvertTo-Json -Compress
                [Console]::Out.WriteLine($reply)
            }
        }
        'read' {
            [byte[]]$secretBytes = @()
            $code = [InterviewCoachCredentialStore]::Read($target, [ref]$secretBytes)
            if ($code -eq 0) {
                $secret = [System.Text.Encoding]::UTF8.GetString($secretBytes)
                [Array]::Clear($secretBytes, 0, $secretBytes.Length)
                $result = @{ ok = $true; found = $true; secret = $secret } | ConvertTo-Json -Compress
                [Console]::Out.WriteLine($result)
            } elseif ($code -eq 1168) {
                [Console]::Out.WriteLine('{"ok":true,"found":false}')
            } elseif ($code -eq 5) {
                [Console]::Out.WriteLine('{"ok":false,"error":"access_denied"}')
            } else {
                [Console]::Out.WriteLine('{"ok":false,"error":"store_unavailable"}')
            }
        }
        'delete' {
            $code = [InterviewCoachCredentialStore]::Delete($target)
            if ($code -eq 0 -or $code -eq 1168) {
                [Console]::Out.WriteLine('{"ok":true}')
            } else {
                $storeError = if ($code -eq 5) { 'access_denied' } else { 'store_unavailable' }
                $reply = @{ ok = $false; error = $storeError } | ConvertTo-Json -Compress
                [Console]::Out.WriteLine($reply)
            }
        }
        default { [Console]::Out.WriteLine('{"ok":false,"error":"store_unavailable"}') }
    }
} catch {
    [Console]::Out.WriteLine('{"ok":false,"error":"store_unavailable"}')
}
