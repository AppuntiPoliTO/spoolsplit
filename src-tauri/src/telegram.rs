use crate::printer::anycubic_cloud::CloudProjectRecord;
use crate::printer::PrinterState;
use reqwest::Client;
use serde_json::{json, Value};

pub fn format_cloud_project_message(proj: &CloudProjectRecord, users: &[String]) -> String {
    let status_label = match proj.state {
        PrinterState::Completed => "✅ Completata",
        PrinterState::Cancelled => "⚠️ Fallita / Annullata",
        _ => "🖨️ Stampa",
    };
    let mut lines = vec![
        format!("🧵 <b>{}</b>", escape_html(&proj.filename)),
        format!("Stato: {} ({:.0}%)", status_label, proj.progress_pct),
    ];
    if proj.state == PrinterState::Cancelled && proj.estimated_grams > proj.used_grams {
        let saved = (proj.estimated_grams - proj.used_grams).max(0.0);
        lines.push(format!(
            "Filamento: <b>{:.1} g</b> (risparmiati {:.1} g)",
            proj.used_grams, saved
        ));
    } else {
        lines.push(format!("Filamento: <b>{:.1} g</b>", proj.used_grams));
    }
    if !proj.materials.is_empty() {
        let mats: Vec<String> = proj
            .materials
            .iter()
            .map(|m| {
                if m.color_hex.is_empty() {
                    format!(
                        "Slot {}: {} ({:.1}g)",
                        m.slot,
                        escape_html(&m.material_type),
                        m.counted_grams
                    )
                } else {
                    format!(
                        "Slot {}: {} {} ({:.1}g)",
                        m.slot,
                        escape_html(&m.material_type),
                        escape_html(&m.color_hex),
                        m.counted_grams
                    )
                }
            })
            .collect();
        lines.push(format!("ACE Pro: {}", mats.join(" | ")));
    }
    let _ = users;
    lines.push("\n👇 <b>Chi ha lanciato questa stampa?</b>".to_string());
    lines.join("\n")
}

fn escape_html(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

pub fn build_assignment_keyboard(project_id: &str, users: &[String]) -> Value {
    let u1 = users.first().map(|s| s.as_str()).unwrap_or("Io");
    let u2 = users.get(1).map(|s| s.as_str()).unwrap_or("Partner");
    json!({
        "inline_keyboard": [
            [
                { "text": format!("👤 {u1}"), "callback_data": format!("sp|self|{project_id}") },
                { "text": format!("👤 {u2}"), "callback_data": format!("sp|partner|{project_id}") }
            ],
            [
                { "text": "⚖️ Dividi 50/50", "callback_data": format!("sp|split5050|{project_id}") },
                { "text": "❌ Escludi (0g)", "callback_data": format!("sp|dismiss|{project_id}") }
            ]
        ]
    })
}

pub async fn send_telegram_message(
    http: &Client,
    token: &str,
    chat_id: i64,
    text: &str,
    reply_markup: Option<Value>,
) -> Option<i64> {
    let url = format!("https://api.telegram.org/bot{token}/sendMessage");
    let mut body = json!({
        "chat_id": chat_id,
        "text": text,
        "parse_mode": "HTML"
    });
    if let Some(kb) = reply_markup {
        body["reply_markup"] = kb;
    }
    let resp = http.post(&url).json(&body).send().await.ok()?;
    let val: Value = resp.json().await.ok()?;
    val.get("result")
        .and_then(|r| r.get("message_id"))
        .and_then(|v| v.as_i64())
}

pub async fn edit_telegram_message(
    http: &Client,
    token: &str,
    chat_id: i64,
    message_id: i64,
    text: &str,
) {
    let url = format!("https://api.telegram.org/bot{token}/editMessageText");
    let _ = http
        .post(&url)
        .json(&json!({
            "chat_id": chat_id,
            "message_id": message_id,
            "text": text,
            "parse_mode": "HTML"
        }))
        .send()
        .await;
}

pub async fn answer_callback(http: &Client, token: &str, cb_id: &str, text: &str) {
    let url = format!("https://api.telegram.org/bot{token}/answerCallbackQuery");
    let _ = http
        .post(&url)
        .json(&json!({ "callback_query_id": cb_id, "text": text }))
        .send()
        .await;
}

pub async fn fetch_telegram_updates(http: &Client, token: &str, offset: i64) -> Vec<Value> {
    let url = format!("https://api.telegram.org/bot{token}/getUpdates");
    let Ok(resp) = http
        .post(&url)
        .json(&json!({ "offset": offset, "timeout": 15 }))
        .send()
        .await
    else {
        return Vec::new();
    };
    let Ok(val) = resp.json::<Value>().await else {
        return Vec::new();
    };
    val.get("result")
        .and_then(|r| r.as_array())
        .cloned()
        .unwrap_or_default()
}
