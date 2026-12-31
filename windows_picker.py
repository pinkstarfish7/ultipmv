"""Explorer folder chooser, run in its own process so a new request can cancel it."""

import ctypes as c
import sys
from uuid import UUID

ole = c.OleDLL("ole32")
PTR = c.c_void_p
DWORD = c.c_ulong
FOS_PICKFOLDERS = 0x20
FOS_FORCEFILESYSTEM = 0x40
ERROR_CANCELLED = 0x800704C7


def guid(value):
    return (c.c_byte * 16).from_buffer_copy(UUID(value).bytes_le)


def method(obj, slot, *args, result=c.HRESULT):
    """Bind a Windows COM interface method by its vtable slot."""
    table = c.cast(obj, c.POINTER(c.POINTER(PTR))).contents
    return c.WINFUNCTYPE(result, PTR, *args)(table[slot])


def release(obj):
    method(obj, 2, result=DWORD)(obj)


def choose_folder():
    # FileOpenDialog class and IFileOpenDialog interface.
    clsid = guid("DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7")
    iid = guid("D57C7288-D4AD-4768-BE02-9D969532D960")
    dialog = PTR()
    ole.CoCreateInstance(clsid, None, 1, iid, c.byref(dialog))
    try:
        flags = DWORD()
        method(dialog, 10, PTR)(dialog, c.byref(flags))  # GetOptions
        method(dialog, 9, DWORD)(dialog, flags.value | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM)
        method(dialog, 17, c.c_wchar_p)(dialog, "UltiPMV - Choose a folder of clips")
        # Keep Explorer's last location for this picker separate from other Python apps.
        method(dialog, 24, PTR)(dialog, guid("9519c017-fcca-41c3-ba43-ed431c1632c7"))
        hr = method(dialog, 3, PTR, result=DWORD)(dialog, None)  # Show
        if hr == ERROR_CANCELLED:
            return None
        if hr:
            raise OSError("Explorer dialog failed (0x%08X)" % hr)
        item = PTR()
        method(dialog, 20, PTR)(dialog, c.byref(item))  # GetResult
        try:
            path = PTR()
            # IShellItem::GetDisplayName(SIGDN_FILESYSPATH)
            method(item, 5, DWORD, PTR)(item, 0x80058000, c.byref(path))
            try:
                return c.wstring_at(path)
            finally:
                c.windll.ole32.CoTaskMemFree(path)
        finally:
            release(item)
    finally:
        release(dialog)


if __name__ == "__main__":
    ole.CoInitializeEx(None, 2)  # COINIT_APARTMENTTHREADED
    try:
        folder = choose_folder()
        if folder:
            sys.stdout.buffer.write(folder.encode("utf-8"))
    finally:
        c.windll.ole32.CoUninitialize()
