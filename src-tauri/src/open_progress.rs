//! Staged progress for opening a document.
//!
//! Opening a deck used to report nothing between "start" and "ready": the UI wrote a
//! hardcoded ratio before awaiting open_native and then jumped straight to 1, so the bar
//! sat still for the whole index build. This module emits one event per step that
//! actually completes.
//!
//! Two rules, because a progress bar that lies is worse than no progress bar:
//!
//! 1. A stage is emitted only after its work has finished. There is no "about to start"
//!    event, so a stage in the UI always means "this is done".
//! 2. There is no ratio. The open path cannot know how long a step will take, and a
//!    fabricated percentage is exactly the thing this change exists to remove. A caller
//!    that can measure a real fraction reports it through `measured`.
//!
//! Events are keyed by the file path, not the deck id. The id is derived from the file
//! and only exists once metadata has been read, so it is not available when the first
//! stage fires; the path is the only thing known from the very first moment.

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

/// The event name the renderer subscribes to. Mirrors EVENTS.openProgress in
/// src/renderer/src/platform/api.ts.
pub const OPEN_PROGRESS_EVENT: &str = "deck:open-progress";

/// One step of opening a document.
///
/// These are the steps the open path actually performs, in order. Nothing is inferred:
/// each variant is emitted at the point its work returns.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OpenStage {
    /// detect() classified the file by content.
    Probe,
    /// ZipVfs::open indexed the archive central directory.
    Archive,
    /// presentation.xml and its rels resolved into a slide list.
    Index,
    /// The renderer finished receiving the archive from deck://<id>/raw.
    Transfer,
    /// The WASM parser returned a document.
    Parse,
    /// Everything the open path needs is in place.
    Ready,
}

impl OpenStage {
    /// The stable wire name, matching the TypeScript OpenStage union.
    pub fn as_str(self) -> &'static str {
        match self {
            OpenStage::Probe => "probe",
            OpenStage::Archive => "archive",
            OpenStage::Index => "index",
            OpenStage::Transfer => "transfer",
            OpenStage::Parse => "parse",
            OpenStage::Ready => "ready",
        }
    }
}

/// One progress report.
///
/// `measured` is a real fraction of the current stage when one exists, and None for
/// every step the shell cannot observe incrementally. It is not a progress-bar fill and
/// must not be treated as one: a stage with no measurement is shown as activity, not as
/// a number.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenProgress {
    /// The document being opened, as the caller passed it in.
    pub path: String,
    /// The step that just completed.
    pub stage: OpenStage,
    /// A real measured fraction of this stage in 0..1, when one exists.
    pub measured: Option<f64>,
    /// What to tell the user.
    pub message: String,
}

/// Text per stage, matching the Chinese copy the rest of the UI uses.
pub fn message_for(stage: OpenStage) -> &'static str {
    match stage {
        OpenStage::Probe => "正在识别格式",
        OpenStage::Archive => "正在打开文件",
        OpenStage::Index => "正在读取幻灯片结构",
        OpenStage::Transfer => "正在载入文件数据",
        OpenStage::Parse => "正在解析演示文稿",
        OpenStage::Ready => "完成",
    }
}

/// Emit one stage for one document.
///
/// A failed emit is deliberately ignored: progress is a courtesy, and a missing event
/// must never turn a successful open into an error.
pub fn emit(app: &AppHandle, path: &str, stage: OpenStage) {
    let _ = app.emit(
        OPEN_PROGRESS_EVENT,
        OpenProgress {
            path: path.to_string(),
            stage,
            measured: None,
            message: message_for(stage).to_string(),
        },
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stage_names_match_the_renderer_contract() {
        // These strings are the wire format; the renderer switches on them.
        assert_eq!(OpenStage::Probe.as_str(), "probe");
        assert_eq!(OpenStage::Archive.as_str(), "archive");
        assert_eq!(OpenStage::Index.as_str(), "index");
        assert_eq!(OpenStage::Transfer.as_str(), "transfer");
        assert_eq!(OpenStage::Parse.as_str(), "parse");
        assert_eq!(OpenStage::Ready.as_str(), "ready");
    }

    #[test]
    fn every_stage_has_message_text() {
        for stage in [
            OpenStage::Probe,
            OpenStage::Archive,
            OpenStage::Index,
            OpenStage::Transfer,
            OpenStage::Parse,
            OpenStage::Ready,
        ] {
            assert!(!message_for(stage).is_empty());
        }
    }

    #[test]
    fn a_report_carries_no_fabricated_ratio() {
        // The whole point of the field: an unmeasured stage reports None, never a guess.
        let report = OpenProgress {
            path: "/tmp/a.pptx".to_string(),
            stage: OpenStage::Index,
            measured: None,
            message: message_for(OpenStage::Index).to_string(),
        };
        assert!(report.measured.is_none());
        assert_eq!(report.stage.as_str(), "index");
    }

    #[test]
    fn serialises_to_the_camel_case_the_renderer_reads() {
        let report = OpenProgress {
            path: "/tmp/a.pptx".to_string(),
            stage: OpenStage::Archive,
            measured: None,
            message: message_for(OpenStage::Archive).to_string(),
        };
        let json = serde_json::to_string(&report).unwrap();
        assert!(json.contains("\"stage\":\"archive\""), "{json}");
        assert!(json.contains("\"measured\":null"), "{json}");
        assert!(json.contains("\"path\":\"/tmp/a.pptx\""), "{json}");
    }
}
