fn main() {
    // Rebuild when the icon changes.
    //
    // tauri-build embeds icons/icon.ico into the Windows resource section, but Cargo does
    // not know that: without this line a changed icon can sit on disk while the linked .exe
    // keeps the one it was built with, and the only symptom is a stale icon in Explorer. CI
    // made that worse for a while — it regenerated the icon on every run, so the file always
    // looked fresh while the build could still link an older copy.
    println!("cargo:rerun-if-changed=icons/icon.ico");
    tauri_build::build()
}
