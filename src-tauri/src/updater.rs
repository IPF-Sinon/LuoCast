//! Checking for a newer release.
//!
//! Scope, deliberately: this finds out whether a newer version exists and tells the user
//! where to get it. It does not download and it does not replace the running executable.
//!
//! That is not timidity. Replacing a running EXE safely needs a signed manifest and a
//! helper process, and a self-updater that is wrong cannot fix itself with a later
//! release — it strands the machine that installed it. Until a release signing key is
//! provisioned and the replacement path has been exercised on Windows, the honest
//! behaviour is to say "a newer version exists" and let the user install it.
//!
//! The network call is native rather than renderer-side for the usual reason: the webview
//! has no business holding a network capability the app does not need to give it.

use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};

/// The repository the app is published from.
const REPO: &str = "IPF-Sinon/LuoCast";

/// Where the release list is read from.
const GITHUB_API: &str = "https://api.github.com";

/// How long a check may take before it is reported as a network failure.
const TIMEOUT: Duration = Duration::from_secs(15);

/// The result of a check, as the UI shows it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    /// The version this build is.
    pub current: String,
    /// The newest release found, or empty when the check failed.
    pub latest: String,
    /// True when `latest` is newer than `current`.
    pub available: bool,
    /// Where a person goes to get it.
    pub url: String,
    /// What the release says, trimmed to a readable length. Empty when there is none.
    pub notes: String,
    /// A human-readable reason when the check could not finish. Empty on success.
    pub error: String,
}

impl UpdateStatus {
    fn unknown(current: &str, error: String) -> Self {
        Self {
            current: current.to_string(),
            latest: String::new(),
            available: false,
            url: format!("https://github.com/{REPO}/releases"),
            notes: String::new(),
            error,
        }
    }
}

/// The last check, so the settings sheet can show it without asking again.
static LAST: Mutex<Option<UpdateStatus>> = Mutex::new(None);

/// The last result, or a status that says no check has run.
pub fn last() -> UpdateStatus {
    if let Ok(slot) = LAST.lock() {
        if let Some(value) = slot.clone() {
            return value;
        }
    }
    UpdateStatus::unknown(crate::APP_VERSION, String::new())
}

fn remember(status: UpdateStatus) -> UpdateStatus {
    if let Ok(mut slot) = LAST.lock() {
        *slot = Some(status.clone());
    }
    status
}

/// Compare two dotted version strings.
///
/// Only the numeric parts decide the order, and a pre-release suffix loses to its own
/// release — `1.2.3-beta` is older than `1.2.3`. Anything unparseable compares as equal,
/// so a malformed tag can never claim to be newer than what is running.
pub fn is_newer(candidate: &str, current: &str) -> bool {
    fn parse(value: &str) -> Option<(Vec<u64>, bool)> {
        let trimmed = value.trim().trim_start_matches('v');
        if trimmed.is_empty() {
            return None;
        }
        let (numbers, suffix) = match trimmed.split_once('-') {
            Some((head, tail)) => (head, !tail.is_empty()),
            None => (trimmed, false),
        };
        let mut parts = Vec::new();
        for part in numbers.split('.') {
            // A trailing non-numeric segment stops the comparison rather than failing it.
            match part.parse::<u64>() {
                Ok(number) => parts.push(number),
                Err(_) => break,
            }
        }
        if parts.is_empty() {
            return None;
        }
        Some((parts, suffix))
    }
    let (Some((mut left, left_pre)), Some((mut right, right_pre))) = (parse(candidate), parse(current))
    else {
        return false;
    };
    // Missing components are zero: 1.3 and 1.3.0 are the same version.
    while left.len() < right.len() {
        left.push(0);
    }
    while right.len() < left.len() {
        right.push(0);
    }
    match left.cmp(&right) {
        std::cmp::Ordering::Greater => true,
        std::cmp::Ordering::Less => false,
        // Same numbers: a release beats a pre-release of the same version.
        std::cmp::Ordering::Equal => !left_pre && right_pre,
    }
}

/** The subset of the GitHub release payload this app reads. */
#[derive(Debug, Deserialize)]
struct Release {
    tag_name: String,
    #[serde(default)]
    body: String,
    #[serde(default)]
    html_url: String,
}

/** The subset of the GitHub error payload worth reporting. */
#[derive(Debug, Deserialize)]
struct ApiError {
    #[serde(default)]
    message: String,
}

/// Read the newest release and compare it with this build.
///
/// `mirror` is an optional base URL that proxies the same paths; it changes transport, not
/// trust — nothing here is authenticated, and the release page it points at is the same
/// repository. A trailing slash is tolerated because people paste URLs both ways.
pub fn check(current: &str, mirror: &str) -> UpdateStatus {
    let base = if mirror.trim().is_empty() {
        GITHUB_API.to_string()
    } else {
        mirror.trim().trim_end_matches('/').to_string()
    };
    let url = format!("{base}/repos/{REPO}/releases/latest");

    let agent = ureq::AgentBuilder::new()
        .timeout(TIMEOUT)
        .user_agent(concat!("LuoCast/", env!("CARGO_PKG_VERSION")))
        .build();

    match agent.get(&url).call() {
        Ok(response) => {
            let text = match response.into_string() {
                Ok(text) => text,
                Err(err) => return remember(UpdateStatus::unknown(current, format!("读取更新信息失败：{err}"))),
            };
            match serde_json::from_str::<Release>(&text) {
                Ok(release) => {
                    let latest = release.tag_name.trim_start_matches('v').to_string();
                    let notes: String = release.body.chars().take(1200).collect();
                    remember(UpdateStatus {
                        current: current.to_string(),
                        available: is_newer(&latest, current),
                        latest,
                        url: if release.html_url.is_empty() {
                            format!("https://github.com/{REPO}/releases")
                        } else {
                            release.html_url
                        },
                        notes,
                        error: String::new(),
                    })
                }
                Err(err) => remember(UpdateStatus::unknown(
                    current,
                    format!("更新信息无法解析：{err}"),
                )),
            }
        }
        // A rate limit is not a failure worth alarming about: the user asked, and the
        // answer is "not now".
        Err(ureq::Error::Status(code, response)) => {
            let detail = response
                .into_string()
                .ok()
                .and_then(|text| serde_json::from_str::<ApiError>(&text).ok())
                .map(|error| error.message)
                .filter(|message| !message.is_empty())
                .unwrap_or_else(|| format!("HTTP {code}"));
            remember(UpdateStatus::unknown(
                current,
                if code == 403 || code == 429 {
                    "检查太频繁，稍后再试".to_string()
                } else {
                    format!("检查更新失败：{detail}")
                },
            ))
        }
        Err(err) => remember(UpdateStatus::unknown(
            current,
            format!("无法连接更新服务：{err}"),
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_patch_release_is_newer() {
        assert!(is_newer("2.4.1", "2.4.0"));
        assert!(!is_newer("2.4.0", "2.4.0"));
    }

    #[test]
    fn a_minor_release_beats_a_patch() {
        assert!(is_newer("2.5.0", "2.4.9"));
        assert!(!is_newer("2.4.0", "2.5.0"));
    }

    #[test]
    fn a_leading_v_and_short_forms_are_accepted() {
        assert!(is_newer("v2.4.0", "2.3.9"));
        // 1.3 and 1.3.0 are the same version, so neither is newer.
        assert!(!is_newer("2.4", "2.4.0"));
        assert!(!is_newer("2.4.0", "2.4"));
        assert!(is_newer("2.5", "2.4.0"));
    }

    #[test]
    fn a_prerelease_loses_to_its_own_release() {
        assert!(is_newer("2.4.0", "2.4.0-beta"));
        assert!(!is_newer("2.4.0-beta", "2.4.0"));
    }

    #[test]
    fn nonsense_never_claims_to_be_newer() {
        // The dangerous direction is a malformed tag offering an "update" that is older.
        assert!(!is_newer("", "2.4.0"));
        assert!(!is_newer("draft", "2.4.0"));
        assert!(!is_newer("v", "2.4.0"));
    }

    #[test]
    fn a_status_without_a_check_says_so_quietly() {
        let status = UpdateStatus::unknown("2.4.0", String::new());
        assert!(!status.available);
        assert!(status.url.contains("releases"));
    }
}
