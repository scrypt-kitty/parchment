//! macOS Dock integration: feeds the app's recent documents to the system, which
//! is what populates the Dock icon's menu and the Apple menu's Recent Items.
//! Clicking one arrives as an ordinary "open file" event, so no extra handling
//! is needed on the way back in.

use objc2::MainThreadMarker;
use objc2_app_kit::NSDocumentController;
use objc2_foundation::{NSString, NSURL};
use tauri::{AppHandle, Runtime};

/// Replaces the system's recent-documents list with `paths`, newest first.
/// AppKit insists on the main thread.
pub fn sync_recents<R: Runtime>(app: &AppHandle<R>, paths: Vec<String>) {
    let _ = app.run_on_main_thread(move || {
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        let controller = NSDocumentController::sharedDocumentController(mtm);
        // Only an empty list clears. Clearing before every refill raced with the
        // adds in the system's list daemon and could leave it empty; noting a
        // file again already moves it to the top, and missing files drop out.
        if paths.is_empty() {
            // SAFETY: `sender` is an optional, unused argument; nil is valid.
            unsafe { controller.clearRecentDocuments(None) };
        }
        // Each note moves the file to the top, so feed them oldest first.
        for path in paths.iter().rev() {
            let url = NSURL::fileURLWithPath(&NSString::from_str(path));
            controller.noteNewRecentDocumentURL(&url);
        }
    });
}
