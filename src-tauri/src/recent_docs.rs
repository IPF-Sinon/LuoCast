//! The Windows shell's recent-documents integration.
//!
//! `SHAddToRecentDocs` tells the shell a file was just used: it updates the user's Recent
//! Items and, through the app's AppUserModelID, the taskbar Jump List for LuoCast.  It does
//! not put a card in Win+Tab's Timeline - that needs a packaged (sparse MSIX) identity and
//! is a separate, signed-package step.

/// Record `path` as a recently used document in the Windows shell.
///
/// The Win32 call returns nothing and cannot fail in a way we can observe, so this cannot
/// break an open. Off Windows it is a no-op.
pub fn note_recent_document(path: &str) {
    #[cfg(windows)]
    {
        use std::ffi::c_void;
        use std::os::windows::ffi::OsStrExt;

        #[link(name = "shell32")]
        extern "system" {
            fn SHAddToRecentDocs(u_flags: u32, pv: *const c_void);
        }

        // SHARD_PATHW = 3: pv is a NUL-terminated wide path.
        const SHARD_PATHW: u32 = 3;
        let mut wide: Vec<u16> = std::ffi::OsStr::new(path).encode_wide().collect();
        wide.push(0);
        unsafe { SHAddToRecentDocs(SHARD_PATHW, wide.as_ptr() as *const c_void) }
    }
    #[cfg(not(windows))]
    {
        let _ = path;
    }
}

/// Give the process a stable AppUserModelID so the shell groups these entries and the
/// Jump List under LuoCast, rather than under the executable path.
pub fn set_app_user_model_id() {
    #[cfg(windows)]
    {
        #[link(name = "shell32")]
        extern "system" {
            fn SetCurrentProcessExplicitAppUserModelID(app_id: *const u16) -> i32;
        }
        let id: Vec<u16> = "com.ipf.sinon.pptplayer\0".encode_utf16().collect();
        unsafe {
            SetCurrentProcessExplicitAppUserModelID(id.as_ptr());
        }
    }
}
