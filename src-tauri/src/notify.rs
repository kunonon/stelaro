//! OS notifications. Every wait and watch notifies only through this command. Notifications remain
//! outside the app's screen (notification center, a locked screen), so only resource names and
//! results written in fixed words may be passed. API server reason messages, logs and terminal
//! output are not passed.

use tauri::AppHandle;
use tauri_plugin_notification::NotificationExt;

/// Upper limit on the length of one line (characters). Resource names are up to 253 characters, so
/// names are not cut.
const LIMIT: usize = 300;

/// Asks the OS to show one notification. Whether the OS actually showed it is unknown (not
/// permitted, focus mode, no notification system), so the UI always shows the same result inside
/// the app too.
#[tauri::command]
pub fn notify(app: AppHandle, title: String, body: String) -> Result<(), String> {
    app.notification()
        .builder()
        .title(plain(&title))
        .body(body_text(&body, cfg!(target_os = "linux")))
        .show()
        .map_err(|error| error.to_string())
}

/// Turns control characters into spaces and limits the length.
fn plain(text: &str) -> String {
    text.chars()
        .take(LIMIT)
        .map(|letter| if letter.is_control() { ' ' } else { letter })
        .collect()
}

/// Some Linux notification bodies interpret HTML-like markup (body-markup in Desktop
/// Notifications), so keep it from becoming markup.
fn body_text(text: &str, markup: bool) -> String {
    let text = plain(text);
    if markup {
        text.replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
    } else {
        text
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notification_text_drops_control_characters_caps_length_and_is_not_markup_on_linux() {
        assert_eq!(plain("web\n\u{1b}[31mdone"), "web  [31mdone");
        assert_eq!(plain(&"a".repeat(1000)).len(), LIMIT);
        assert_eq!(body_text("<b>a</b> & b", false), "<b>a</b> & b");
        assert_eq!(
            body_text("<b>a</b> & b", true),
            "&lt;b&gt;a&lt;/b&gt; &amp; b"
        );
    }
}
